package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

type memoryStore struct{ token string }

func (m *memoryStore) Load() (string, error)   { return m.token, nil }
func (m *memoryStore) Save(token string) error { m.token = token; return nil }
func (m *memoryStore) Delete() error           { m.token = ""; return nil }

func TestPairStoresTheTokenAndGateway(t *testing.T) {
	t.Setenv("SETTLE_CONNECTOR_HOME", t.TempDir())
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/v1/connector/pair" {
			http.NotFound(w, r)
			return
		}
		var body pairRequest
		_ = json.NewDecoder(r.Body).Decode(&body)
		if body.Code != "ABCD-EFGH" {
			w.WriteHeader(http.StatusUnprocessableEntity)
			w.Write([]byte(`{"error":{"code":"pairing_code_invalid","message":"That code didn't work."}}`))
			return
		}
		w.WriteHeader(http.StatusCreated)
		w.Write([]byte(`{"device_token":"tok123","connection_id":"c0ffee00-0000-4000-8000-000000000001","gateway_url":"wss://gw.example/connect"}`))
	}))
	defer api.Close()

	store := &memoryStore{}
	cfg := defaultConfig()
	cfg.APIURL = api.URL
	if _, err := Pair(context.Background(), cfg, store, "WRONG-CODE"); err == nil || err.Error() != "That code didn't work." {
		t.Fatalf("expected the server's message, got %v", err)
	}
	got, err := Pair(context.Background(), cfg, store, " ABCD-EFGH ")
	if err != nil {
		t.Fatal(err)
	}
	if store.token != "tok123" || got.GatewayURL != "wss://gw.example/connect" {
		t.Fatalf("token %q, config %+v", store.token, got)
	}
	reloaded, err := LoadConfig()
	if err != nil || reloaded.GatewayURL != "wss://gw.example/connect" || reloaded.TallyPort != 9000 {
		t.Fatalf("config not saved: %+v %v", reloaded, err)
	}
}
