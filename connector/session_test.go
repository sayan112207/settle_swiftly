package main

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/coder/websocket"
)

// fakeGateway accepts one connector, checks its token, sends welcome, then
// whatever the test scripts.
func fakeGateway(t *testing.T, token string, script func(ctx context.Context, conn *websocket.Conn)) *httptest.Server {
	t.Helper()
	return httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer "+token {
			http.Error(w, "nope", http.StatusUnauthorized)
			return
		}
		conn, err := websocket.Accept(w, r, nil)
		if err != nil {
			t.Error(err)
			return
		}
		defer conn.CloseNow()
		ctx := r.Context()
		send(t, ctx, conn, WelcomeFrame{Type: "welcome", ConnectionID: "c0ffee00-0000-4000-8000-000000000001"})
		script(ctx, conn)
	}))
}

func send(t *testing.T, ctx context.Context, conn *websocket.Conn, v any) {
	t.Helper()
	data, _ := json.Marshal(v)
	if err := conn.Write(ctx, websocket.MessageText, data); err != nil {
		t.Error(err)
	}
}

// readUntil reads frames until one of the wanted type arrives.
func readUntil(t *testing.T, ctx context.Context, conn *websocket.Conn, want string) []byte {
	t.Helper()
	for {
		_, data, err := conn.Read(ctx)
		if err != nil {
			t.Fatalf("waiting for %s: %v", want, err)
		}
		var frame Frame
		_ = json.Unmarshal(data, &frame)
		if frame.Type == want {
			return data
		}
	}
}

// drain reads until the connector hangs up.
func drain(ctx context.Context, conn *websocket.Conn) {
	for {
		if _, _, err := conn.Read(ctx); err != nil {
			return
		}
	}
}

func wsURL(server *httptest.Server) string { return "ws" + strings.TrimPrefix(server.URL, "http") }

func TestSessionRelaysTallyRequestsAndStopsOnBye(t *testing.T) {
	tally := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		w.Write([]byte("<ECHO>" + string(body) + "</ECHO>"))
	}))
	defer tally.Close()

	got := make(chan TallyResponseFrame, 1)
	hello := make(chan HelloFrame, 1)
	gateway := fakeGateway(t, "tok", func(ctx context.Context, conn *websocket.Conn) {
		var h HelloFrame
		_ = json.Unmarshal(readUntil(t, ctx, conn, "hello"), &h)
		hello <- h
		readUntil(t, ctx, conn, "status")
		send(t, ctx, conn, TallyRequestFrame{Type: "tally_request", ID: "11111111-1111-4111-8111-111111111111", Body: "<Q/>", TimeoutMS: 2000})
		var reply TallyResponseFrame
		_ = json.Unmarshal(readUntil(t, ctx, conn, "tally_response"), &reply)
		got <- reply
		send(t, ctx, conn, ByeFrame{Type: "bye", Reason: "revoked"})
		drain(ctx, conn)
	})
	defer gateway.Close()

	session := &Session{
		Config: Config{GatewayURL: wsURL(gateway)},
		Token:  "tok",
		Tally:  clientFor(t, tally),
		Logger: log.New(io.Discard, "", 0),
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	err := session.Run(ctx)
	if !errors.Is(err, errRevoked) {
		t.Fatalf("expected errRevoked, got %v", err)
	}
	if h := <-hello; h.Protocol != ProtocolVersion || h.ConnectorVersion == "" {
		t.Fatalf("bad hello: %+v", h)
	}
	reply := <-got
	if !reply.OK || reply.Status != 200 || reply.Body == nil || *reply.Body != "<ECHO><Q/></ECHO>" {
		t.Fatalf("bad reply: %+v", reply)
	}
}

func TestSessionReportsTallyErrorsInTheReply(t *testing.T) {
	closed := httptest.NewServer(http.NotFoundHandler())
	tally := clientFor(t, closed)
	closed.Close()

	got := make(chan TallyResponseFrame, 1)
	gateway := fakeGateway(t, "tok", func(ctx context.Context, conn *websocket.Conn) {
		readUntil(t, ctx, conn, "status")
		send(t, ctx, conn, TallyRequestFrame{Type: "tally_request", ID: "22222222-2222-4222-8222-222222222222", Body: "<Q/>", TimeoutMS: 1000})
		var reply TallyResponseFrame
		_ = json.Unmarshal(readUntil(t, ctx, conn, "tally_response"), &reply)
		got <- reply
		send(t, ctx, conn, ByeFrame{Type: "bye", Reason: "replaced"})
		drain(ctx, conn)
	})
	defer gateway.Close()

	session := &Session{Config: Config{GatewayURL: wsURL(gateway)}, Token: "tok", Tally: tally, Logger: log.New(io.Discard, "", 0)}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := session.Run(ctx); !errors.Is(err, errReplaced) {
		t.Fatalf("expected errReplaced, got %v", err)
	}
	reply := <-got
	if reply.OK || reply.Error == nil || reply.Error.Code != "tally_unreachable" {
		t.Fatalf("bad reply: %+v", reply)
	}
}

func TestRejectedTokenIsRevokedAndNotRetried(t *testing.T) {
	gateway := fakeGateway(t, "right", func(context.Context, *websocket.Conn) {})
	defer gateway.Close()
	attempts := 0
	err := RunForever(context.Background(), func() (*Session, error) {
		attempts++
		return &Session{Config: Config{GatewayURL: wsURL(gateway)}, Token: "wrong", Tally: &TallyClient{}, Logger: log.New(io.Discard, "", 0)}, nil
	}, log.New(io.Discard, "", 0))
	if !errors.Is(err, errRevoked) || attempts != 1 {
		t.Fatalf("expected one attempt and errRevoked, got %d, %v", attempts, err)
	}
}

func TestReconnectsAfterADrop(t *testing.T) {
	minBackoff, maxBackoff = 10*time.Millisecond, 20*time.Millisecond
	var connections atomic.Int32
	gateway := fakeGateway(t, "tok", func(ctx context.Context, conn *websocket.Conn) {
		if connections.Add(1) < 3 {
			conn.CloseNow() // drop
			return
		}
		send(t, ctx, conn, ByeFrame{Type: "bye", Reason: "revoked"})
		drain(ctx, conn)
	})
	defer gateway.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	err := RunForever(ctx, func() (*Session, error) {
		return &Session{Config: Config{GatewayURL: wsURL(gateway)}, Token: "tok", Tally: &TallyClient{Port: 1}, Logger: log.New(io.Discard, "", 0)}, nil
	}, log.New(io.Discard, "", 0))
	if !errors.Is(err, errRevoked) || connections.Load() != 3 {
		t.Fatalf("expected 3 connections then errRevoked, got %d, %v", connections.Load(), err)
	}
}
