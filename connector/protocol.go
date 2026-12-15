package main

// Frames exchanged with the gateway over the WebSocket. These mirror
// src/lib/tally/protocol.ts by hand; change both together.

// ProtocolVersion is sent in hello. Bump it with protocol.ts.
const ProtocolVersion = 1

// MaxTallyReplyBytes caps one Tally reply; bigger ones are refused, not truncated.
const MaxTallyReplyBytes = 8 << 20

// Frame is any message, read just far enough to learn its type.
type Frame struct {
	Type string `json:"type"`
}

// HelloFrame introduces the connector after the gateway's welcome.
type HelloFrame struct {
	Type             string `json:"type"` // "hello"
	Protocol         int    `json:"protocol"`
	ConnectorVersion string `json:"connector_version"`
	MachineName      string `json:"machine_name"`
	OS               string `json:"os"`
}

// StatusFrame reports whether Tally answers on its port. Sent on connect,
// on every change, and once a minute so the app can show "last seen".
type StatusFrame struct {
	Type           string `json:"type"` // "status"
	TallyReachable bool   `json:"tally_reachable"`
	TallyPort      int    `json:"tally_port"`
}

// TallyRequestFrame asks the connector to post Body to Tally.
type TallyRequestFrame struct {
	Type      string `json:"type"` // "tally_request"
	ID        string `json:"id"`
	Body      string `json:"body"`
	TimeoutMS int    `json:"timeout_ms"`
}

// TallyError says why Tally couldn't be asked or didn't answer.
type TallyError struct {
	Code    string `json:"code"` // tally_unreachable | no_reply | timeout | http_error | too_large | busy
	Message string `json:"message"`
}

// TallyResponseFrame answers one TallyRequestFrame.
type TallyResponseFrame struct {
	Type   string      `json:"type"` // "tally_response"
	ID     string      `json:"id"`
	OK     bool        `json:"ok"`
	Status int         `json:"status,omitempty"`
	Body   *string     `json:"body,omitempty"`
	Error  *TallyError `json:"error,omitempty"`
}

// WelcomeFrame is the gateway's first frame on a new socket.
type WelcomeFrame struct {
	Type         string `json:"type"` // "welcome"
	ConnectionID string `json:"connection_id"`
}

// ByeFrame means the server closed this connection on purpose.
type ByeFrame struct {
	Type   string `json:"type"`   // "bye"
	Reason string `json:"reason"` // revoked | replaced
}
