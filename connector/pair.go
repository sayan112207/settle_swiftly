package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"strings"
	"time"
)

type pairRequest struct {
	Code             string `json:"code"`
	MachineName      string `json:"machine_name"`
	ConnectorVersion string `json:"connector_version"`
}

type pairReply struct {
	DeviceToken  string `json:"device_token"`
	ConnectionID string `json:"connection_id"`
	GatewayURL   string `json:"gateway_url"`
}

type apiError struct {
	Error struct {
		Code    string `json:"code"`
		Message string `json:"message"`
	} `json:"error"`
}

// Pair swaps a pairing code from Settings for a device token, stores the
// token, and remembers where the gateway is.
func Pair(ctx context.Context, cfg Config, store TokenStore, code string) (Config, error) {
	machine, _ := os.Hostname()
	body, _ := json.Marshal(pairRequest{Code: strings.TrimSpace(code), MachineName: machine, ConnectorVersion: Version})
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, strings.TrimRight(cfg.APIURL, "/")+"/api/v1/connector/pair", bytes.NewReader(body))
	if err != nil {
		return cfg, err
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return cfg, fmt.Errorf("couldn't reach Settle Swiftly: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusCreated {
		var failure apiError
		if json.NewDecoder(resp.Body).Decode(&failure) == nil && failure.Error.Message != "" {
			return cfg, fmt.Errorf("%s", failure.Error.Message)
		}
		return cfg, fmt.Errorf("pairing failed (HTTP %d)", resp.StatusCode)
	}
	var reply pairReply
	if err := json.NewDecoder(resp.Body).Decode(&reply); err != nil {
		return cfg, fmt.Errorf("unexpected reply from Settle Swiftly: %w", err)
	}
	if reply.DeviceToken == "" || reply.GatewayURL == "" {
		return cfg, fmt.Errorf("unexpected reply from Settle Swiftly")
	}
	if err := store.Save(reply.DeviceToken); err != nil {
		return cfg, fmt.Errorf("couldn't store the device token: %w", err)
	}
	cfg.GatewayURL = reply.GatewayURL
	cfg.ConnectionID = reply.ConnectionID
	return cfg, SaveConfig(cfg)
}
