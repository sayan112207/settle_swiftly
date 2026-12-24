package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
)

// Config is what the connector remembers between runs. The device token is
// not here: it lives in the OS credential store (see store_*.go).
type Config struct {
	// APIURL is the app's origin, used for pairing.
	APIURL string `json:"api_url"`
	// GatewayURL is the wss:// address the app handed out at pairing.
	GatewayURL   string `json:"gateway_url"`
	ConnectionID string `json:"connection_id"`
	// TallyHost is 127.0.0.1 unless AllowLAN is set for a multi-user Tally server.
	TallyHost string `json:"tally_host"`
	TallyPort int    `json:"tally_port"`
	AllowLAN  bool   `json:"allow_lan"`
}

// DefaultAPIURL is where a fresh install pairs.
const DefaultAPIURL = "https://settleswiftly.com"

func defaultConfig() Config {
	return Config{APIURL: DefaultAPIURL, TallyHost: "127.0.0.1", TallyPort: 9000}
}

// configDir is per machine on Windows (the connector runs for the whole PC,
// whoever is signed in) and per user elsewhere, which is only for development.
func configDir() (string, error) {
	if dir := os.Getenv("SETTLE_CONNECTOR_HOME"); dir != "" {
		return dir, nil
	}
	if runtime.GOOS == "windows" {
		base := os.Getenv("ProgramData")
		if base == "" {
			return "", errors.New("ProgramData is not set")
		}
		return filepath.Join(base, "SettleSwiftly", "Connector"), nil
	}
	base, err := os.UserConfigDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(base, "settle-swiftly-connector"), nil
}

// LoadConfig reads the config, or returns defaults when there is none yet.
func LoadConfig() (Config, error) {
	cfg := defaultConfig()
	dir, err := configDir()
	if err != nil {
		return cfg, err
	}
	data, err := os.ReadFile(filepath.Join(dir, "config.json"))
	if errors.Is(err, os.ErrNotExist) {
		return cfg, nil
	}
	if err != nil {
		return cfg, err
	}
	if err := json.Unmarshal(data, &cfg); err != nil {
		return cfg, fmt.Errorf("config.json is damaged: %w", err)
	}
	return cfg, nil
}

// SaveConfig writes the config, readable only by its owner.
func SaveConfig(cfg Config) error {
	dir, err := configDir()
	if err != nil {
		return err
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	data, err := json.MarshalIndent(cfg, "", "  ")
	if err != nil {
		return err
	}
	return writeFileAtomic(filepath.Join(dir, "config.json"), data, 0o600)
}

// writeFileAtomic replaces path with data, or leaves it as it was: the data
// goes to a temporary file in the same folder first, and is renamed over the
// old file only once it is fully written.
func writeFileAtomic(path string, data []byte, perm os.FileMode) error {
	tmp, err := os.CreateTemp(filepath.Dir(path), "."+filepath.Base(path)+".*")
	if err != nil {
		return err
	}
	name := tmp.Name()
	defer os.Remove(name) // a no-op once renamed
	if err := tmp.Chmod(perm); err != nil && runtime.GOOS != "windows" {
		tmp.Close()
		return err
	}
	if _, err := tmp.Write(data); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Sync(); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	return os.Rename(name, path)
}
