package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"math/rand/v2"
	"net/http"
	"os"
	"runtime"
	"sync/atomic"
	"time"

	"github.com/coder/websocket"
)

var (
	// errRevoked: the server disconnected this connector; pair again to reconnect.
	errRevoked = errors.New("this connector was disconnected in Settle Swiftly; pair it again to reconnect")
	// errReplaced: another connector process took over this connection.
	errReplaced = errors.New("another copy of the connector took over this connection")
)

// Timings, variables so tests can shorten them.
var (
	pingEvery   = 30 * time.Second
	statusEvery = 60 * time.Second
	maxBackoff  = 5 * time.Minute
	minBackoff  = time.Second
)

// requestQueue bounds how many Tally requests may wait; beyond it the gateway
// gets "busy" rather than an ever-growing backlog.
const requestQueue = 16

// Session is one WebSocket connection to the gateway.
type Session struct {
	Config Config
	Token  string
	Tally  *TallyClient
	Logger *log.Logger
}

// Run connects and serves until the socket drops (an error to retry), or the
// server says goodbye (errRevoked / errReplaced, not to retry).
func (s *Session) Run(ctx context.Context) error {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()

	header := http.Header{}
	header.Set("Authorization", "Bearer "+s.Token)
	// The client's timeout bounds the handshake only: a gateway that accepts
	// the TCP connection and then stalls can't hang the connector forever.
	conn, resp, err := websocket.Dial(ctx, s.Config.GatewayURL, &websocket.DialOptions{
		HTTPHeader: header,
		HTTPClient: &http.Client{Timeout: 30 * time.Second},
	})
	if err != nil {
		if resp != nil && resp.StatusCode == http.StatusUnauthorized {
			return errRevoked
		}
		return fmt.Errorf("couldn't reach the gateway: %w", err)
	}
	defer conn.CloseNow()
	conn.SetReadLimit(MaxTallyReplyBytes + (1 << 20))

	send := func(v any) error {
		data, err := json.Marshal(v)
		if err != nil {
			return err
		}
		writeCtx, done := context.WithTimeout(ctx, 30*time.Second)
		defer done()
		return conn.Write(writeCtx, websocket.MessageText, data)
	}

	requests := make(chan TallyRequestFrame, requestQueue)
	go s.serveRequests(ctx, requests, send)
	go s.heartbeat(ctx, send)

	for {
		_, data, err := conn.Read(ctx)
		if err != nil {
			if ctx.Err() != nil {
				return ctx.Err()
			}
			return fmt.Errorf("connection to the gateway dropped: %w", err)
		}
		var frame Frame
		if json.Unmarshal(data, &frame) != nil {
			continue
		}
		switch frame.Type {
		case "welcome":
			machine, _ := os.Hostname()
			if err := send(HelloFrame{Type: "hello", Protocol: ProtocolVersion, ConnectorVersion: Version, MachineName: machine, OS: runtime.GOOS + "/" + runtime.GOARCH}); err != nil {
				return err
			}
			if err := send(s.status(ctx)); err != nil {
				return err
			}
			s.Logger.Printf("connected to the gateway")
		case "tally_request":
			var req TallyRequestFrame
			if json.Unmarshal(data, &req) != nil || req.ID == "" {
				continue
			}
			select {
			case requests <- req:
			default:
				_ = send(TallyResponseFrame{Type: "tally_response", ID: req.ID, OK: false, Error: &TallyError{Code: "busy", Message: "Too many Tally requests are waiting."}})
			}
		case "bye":
			var bye ByeFrame
			_ = json.Unmarshal(data, &bye)
			_ = conn.Close(websocket.StatusNormalClosure, "bye")
			if bye.Reason == "replaced" {
				return errReplaced
			}
			return errRevoked
		case "pong":
		}
	}
}

// serveRequests posts requests to Tally one at a time, in arrival order.
func (s *Session) serveRequests(ctx context.Context, requests <-chan TallyRequestFrame, send func(any) error) {
	for {
		select {
		case <-ctx.Done():
			return
		case req := <-requests:
			timeout := time.Duration(req.TimeoutMS) * time.Millisecond
			if timeout <= 0 {
				timeout = 60 * time.Second
			}
			status, body, err := s.Tally.Post(ctx, req.Body, timeout)
			reply := TallyResponseFrame{Type: "tally_response", ID: req.ID}
			if err != nil {
				code := "http_error"
				var failure *tallyFailure
				if errors.As(err, &failure) {
					code = failure.code
				}
				reply.Error = &TallyError{Code: code, Message: truncate(err.Error(), 500)}
			} else {
				reply.OK, reply.Status, reply.Body = true, status, &body
			}
			if err := send(reply); err != nil {
				s.Logger.Printf("couldn't send Tally's reply: %v", err)
			}
		}
	}
}

// heartbeat pings every pingEvery (answered by the gateway without waking it)
// and reports Tally's reachability every statusEvery.
func (s *Session) heartbeat(ctx context.Context, send func(any) error) {
	ping := time.NewTicker(pingEvery)
	status := time.NewTicker(statusEvery)
	defer ping.Stop()
	defer status.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ping.C:
			_ = send(Frame{Type: "ping"})
		case <-status.C:
			_ = send(s.status(ctx))
		}
	}
}

func (s *Session) status(ctx context.Context) StatusFrame {
	return StatusFrame{Type: "status", TallyReachable: s.Tally.Reachable(ctx), TallyPort: s.Tally.Port}
}

func truncate(value string, max int) string {
	if len(value) <= max {
		return value
	}
	return value[:max]
}

// RunForever keeps a session up, reconnecting with capped exponential backoff
// and jitter. It returns only when the server says not to reconnect, or ctx ends.
func RunForever(ctx context.Context, newSession func() (*Session, error), logger *log.Logger) error {
	backoff := minBackoff
	var attempts atomic.Int64
	for {
		session, err := newSession()
		if err != nil {
			return err
		}
		started := time.Now()
		err = session.Run(ctx)
		attempts.Add(1)
		if errors.Is(err, errRevoked) || errors.Is(err, errReplaced) || ctx.Err() != nil {
			return err
		}
		if time.Since(started) > time.Minute {
			backoff = minBackoff
		}
		wait := backoff/2 + time.Duration(rand.Int64N(int64(backoff/2)+1))
		logger.Printf("%v; retrying in %s", err, wait.Round(time.Second))
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(wait):
		}
		backoff = min(backoff*2, maxBackoff)
	}
}
