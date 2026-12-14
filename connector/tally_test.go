package main

import (
	"context"
	"errors"
	"net"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"time"
)

func clientFor(t *testing.T, server *httptest.Server) *TallyClient {
	t.Helper()
	host, port, err := net.SplitHostPort(strings.TrimPrefix(server.URL, "http://"))
	if err != nil {
		t.Fatal(err)
	}
	p, _ := strconv.Atoi(port)
	return &TallyClient{Host: host, Port: p, HTTP: server.Client()}
}

func TestPostReturnsTallysReply(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			t.Errorf("method %s", r.Method)
		}
		w.Write([]byte("<ENVELOPE><STATUS>1</STATUS></ENVELOPE>"))
	}))
	defer server.Close()
	status, body, err := clientFor(t, server).Post(context.Background(), "<ENVELOPE/>", time.Second)
	if err != nil || status != 200 || !strings.Contains(body, "<STATUS>1") {
		t.Fatalf("got %d %q %v", status, body, err)
	}
}

func TestRefusesHostsOtherThanThisComputer(t *testing.T) {
	for _, host := range []string{"10.0.0.5", "example.com", "8.8.8.8"} {
		client := &TallyClient{Host: host, Port: 9000, HTTP: http.DefaultClient}
		_, _, err := client.Post(context.Background(), "<X/>", time.Second)
		var failure *tallyFailure
		if !errors.As(err, &failure) || !strings.Contains(err.Error(), "refusing") {
			t.Errorf("%s: expected refusal, got %v", host, err)
		}
	}
	lan := &TallyClient{Host: "8.8.8.8", Port: 9000, AllowLAN: true, HTTP: http.DefaultClient}
	if _, err := lan.address(); err == nil {
		t.Error("allow_lan must still refuse public addresses")
	}
	private := &TallyClient{Host: "192.168.1.20", Port: 9000, AllowLAN: true}
	if _, err := private.address(); err != nil {
		t.Errorf("allow_lan should permit a private address: %v", err)
	}
}

func TestTimeoutAndUnreachableAreDistinguished(t *testing.T) {
	slow := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		select {
		case <-time.After(2 * time.Second):
		case <-r.Context().Done():
		}
	}))
	defer slow.Close()
	_, _, err := clientFor(t, slow).Post(context.Background(), "<X/>", 100*time.Millisecond)
	var failure *tallyFailure
	if !errors.As(err, &failure) || failure.code != "timeout" {
		t.Fatalf("expected timeout, got %v", err)
	}

	closed := httptest.NewServer(http.NotFoundHandler())
	client := clientFor(t, closed)
	closed.Close()
	_, _, err = client.Post(context.Background(), "<X/>", time.Second)
	if !errors.As(err, &failure) || failure.code != "tally_unreachable" {
		t.Fatalf("expected tally_unreachable, got %v", err)
	}
	if client.Reachable(context.Background()) {
		t.Fatal("closed port reported reachable")
	}
}

func TestRefusesOversizedReplies(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Write(make([]byte, MaxTallyReplyBytes+10))
	}))
	defer server.Close()
	_, _, err := clientFor(t, server).Post(context.Background(), "<X/>", 5*time.Second)
	var failure *tallyFailure
	if !errors.As(err, &failure) || failure.code != "too_large" {
		t.Fatalf("expected too_large, got %v", err)
	}
}

func TestDecodesUTF16Replies(t *testing.T) {
	// "<A>₹ 😀</A>" as UTF-16LE with a byte order mark.
	utf16le := []byte{0xFF, 0xFE}
	for _, r := range []uint16{'<', 'A', '>', 0x20B9, ' ', 0xD83D, 0xDE00, '<', '/', 'A', '>'} {
		utf16le = append(utf16le, byte(r), byte(r>>8))
	}
	if got := decodeTallyText(utf16le); got != "<A>₹ 😀</A>" {
		t.Fatalf("got %q", got)
	}
	if got := decodeTallyText([]byte("\xEF\xBB\xBF<A/>")); got != "<A/>" {
		t.Fatalf("BOM not stripped: %q", got)
	}
}
