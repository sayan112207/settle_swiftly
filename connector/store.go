package main

// TokenStore keeps the device token. Windows uses Credential Manager
// (store_windows.go); other systems, used only for development, use a file
// readable by its owner (store_other.go).
type TokenStore interface {
	Load() (string, error)
	Save(token string) error
	Delete() error
}

// credentialTarget names the token in the credential store.
const credentialTarget = "SettleSwiftly/TallyConnector"
