package main

import (
	"crypto/sha256"
	"encoding/hex"
	"os"
	"path/filepath"
	"strings"
)

// TokenStore keeps the device token. Windows uses Credential Manager
// (store_windows.go); other systems, used only for development, use a file
// readable by its owner (store_other.go).
type TokenStore interface {
	Load() (string, error)
	Save(token string) error
	Delete() error
}

// credentialTarget names the token in the credential store. The default
// install keeps the original name; a config set apart with
// SETTLE_CONNECTOR_HOME gets a name of its own, so pairing it can't replace
// another config's token.
func credentialTarget() string {
	const base = "SettleSwiftly/TallyConnector"
	dir := os.Getenv("SETTLE_CONNECTOR_HOME")
	if dir == "" {
		return base
	}
	if abs, err := filepath.Abs(dir); err == nil {
		dir = abs
	}
	sum := sha256.Sum256([]byte(strings.ToLower(filepath.Clean(dir))))
	return base + "/" + hex.EncodeToString(sum[:6])
}
