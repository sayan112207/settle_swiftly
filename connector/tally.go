package main

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"strconv"
	"time"
)

// TallyClient posts XML to TallyPrime's HTTP server. By default it refuses any
// host but this computer: Tally's port has no login of its own, so the
// connector must never become a way to reach some other machine's Tally.
type TallyClient struct {
	Host     string
	Port     int
	AllowLAN bool
	HTTP     *http.Client
}

// NewTallyClient builds a client from the config.
func NewTallyClient(cfg Config) *TallyClient {
	return &TallyClient{Host: cfg.TallyHost, Port: cfg.TallyPort, AllowLAN: cfg.AllowLAN, HTTP: &http.Client{}}
}

func (c *TallyClient) address() (string, error) {
	host := c.Host
	if host == "" {
		host = "127.0.0.1"
	}
	if !c.AllowLAN && !isLoopback(host) {
		return "", fmt.Errorf("refusing Tally host %q: only this computer is allowed unless allow_lan is set", host)
	}
	if c.AllowLAN && !isLoopback(host) && !isPrivate(host) {
		return "", fmt.Errorf("refusing Tally host %q: allow_lan permits private network addresses only", host)
	}
	if c.Port < 1 || c.Port > 65535 {
		return "", fmt.Errorf("Tally port %d is out of range", c.Port)
	}
	return net.JoinHostPort(host, strconv.Itoa(c.Port)), nil
}

func isLoopback(host string) bool {
	if host == "localhost" {
		return true
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}

func isPrivate(host string) bool {
	ip := net.ParseIP(host)
	return ip != nil && ip.IsPrivate()
}

// Reachable reports whether something is listening on Tally's port.
func (c *TallyClient) Reachable(ctx context.Context) bool {
	addr, err := c.address()
	if err != nil {
		return false
	}
	dialer := net.Dialer{Timeout: 2 * time.Second}
	conn, err := dialer.DialContext(ctx, "tcp", addr)
	if err != nil {
		return false
	}
	_ = conn.Close()
	return true
}

// tallyFailure carries the protocol error code for the gateway.
type tallyFailure struct {
	code string
	err  error
}

func (f *tallyFailure) Error() string { return f.err.Error() }

// Post sends one XML request and returns Tally's HTTP status and body.
func (c *TallyClient) Post(ctx context.Context, body string, timeout time.Duration) (int, string, error) {
	addr, err := c.address()
	if err != nil {
		return 0, "", &tallyFailure{"tally_unreachable", err}
	}
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, "http://"+addr, bytes.NewBufferString(body))
	if err != nil {
		return 0, "", &tallyFailure{"http_error", err}
	}
	req.Header.Set("Content-Type", "text/xml; charset=utf-8")
	resp, err := c.HTTP.Do(req)
	if err != nil {
		if errors.Is(ctx.Err(), context.DeadlineExceeded) {
			return 0, "", &tallyFailure{"timeout", fmt.Errorf("Tally didn't answer within %s", timeout)}
		}
		// Only a failed dial proves Tally never got the request. Anything after
		// it (a reset, a dropped connection) may have reached Tally, so the app
		// must check before sending it again.
		var opErr *net.OpError
		if errors.As(err, &opErr) && opErr.Op == "dial" {
			return 0, "", &tallyFailure{"tally_unreachable", fmt.Errorf("Tally isn't answering on %s; is it open with a company loaded?", addr)}
		}
		return 0, "", &tallyFailure{"no_reply", fmt.Errorf("Tally's connection dropped before it answered: %v", err)}
	}
	defer resp.Body.Close()
	data, err := io.ReadAll(io.LimitReader(resp.Body, MaxTallyReplyBytes+1))
	if err != nil {
		if errors.Is(ctx.Err(), context.DeadlineExceeded) {
			return 0, "", &tallyFailure{"timeout", fmt.Errorf("Tally didn't finish answering within %s", timeout)}
		}
		return 0, "", &tallyFailure{"http_error", err}
	}
	if len(data) > MaxTallyReplyBytes {
		return 0, "", &tallyFailure{"too_large", fmt.Errorf("Tally's reply is over %d MB", MaxTallyReplyBytes>>20)}
	}
	return resp.StatusCode, decodeTallyText(data), nil
}

// decodeTallyText returns Tally's reply as a string. TallyPrime answers in
// UTF-8 or UTF-16 depending on its settings; UTF-16 is detected by its byte
// order mark and converted.
func decodeTallyText(data []byte) string {
	if len(data) >= 2 && (data[0] == 0xFF && data[1] == 0xFE || data[0] == 0xFE && data[1] == 0xFF) {
		little := data[0] == 0xFF
		units := make([]rune, 0, len(data)/2)
		for i := 2; i+1 < len(data); i += 2 {
			var u uint16
			if little {
				u = uint16(data[i]) | uint16(data[i+1])<<8
			} else {
				u = uint16(data[i])<<8 | uint16(data[i+1])
			}
			units = append(units, rune(u))
		}
		return string(utf16Decode(units))
	}
	return string(bytes.TrimPrefix(data, []byte{0xEF, 0xBB, 0xBF}))
}

// utf16Decode joins surrogate pairs.
func utf16Decode(units []rune) []rune {
	out := make([]rune, 0, len(units))
	for i := 0; i < len(units); i++ {
		u := units[i]
		if u >= 0xD800 && u < 0xDC00 && i+1 < len(units) && units[i+1] >= 0xDC00 && units[i+1] < 0xE000 {
			out = append(out, (u-0xD800)<<10+(units[i+1]-0xDC00)+0x10000)
			i++
			continue
		}
		out = append(out, u)
	}
	return out
}
