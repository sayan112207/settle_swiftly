# Settle Swiftly connector for TallyPrime

A small Windows program that runs on the PC where TallyPrime runs. It talks to Tally on
`127.0.0.1:9000`, and to Settle Swiftly over one outbound WebSocket, so the customer never opens a
port. It has no business logic: the app decides what to ask Tally, and the connector relays the
request and the answer. Protocol: [`docs/tally-connector-protocol.md`](../docs/tally-connector-protocol.md).

```
main.go          CLI: pair · run · check · unpair · version
pair.go          POST /api/v1/connector/pair, saves the token and config
session.go       the WebSocket session, request queue, ping/status timers, reconnect with backoff
tally.go         HTTP to Tally: loopback only (private LAN with allow_lan), 8 MB cap, UTF-16 decoding
config.go        %ProgramData%\SettleSwiftly\Connector\config.json (SETTLE_CONNECTOR_HOME overrides)
store_windows.go device token in Windows Credential Manager (stdlib syscall, no cgo)
store_other.go   0600 file, for development on macOS and Linux
protocol.go      frames; mirrors src/lib/tally/protocol.ts
```

The only dependency is `github.com/coder/websocket`.

## Use

In TallyPrime: **F1 Help → Settings → Connectivity → Client/Server configuration**. Set _TallyPrime
acts as_ to **Both** (or Server), set the port to 9000, and keep the company open.

```bat
settle-connector check                 :: is Tally answering?
settle-connector pair ABCD-EFGH        :: code from Settings → Integrations → Tally
settle-connector run                   :: stay connected; Ctrl+C to stop
settle-connector unpair
```

Flags go before the code: `settle-connector pair --api https://staging.settleswiftly.com ABCD-EFGH`.
For a multi-user Tally server on the office LAN, set `"tally_host"` and `"allow_lan": true` in
`config.json`. Only private addresses are allowed.

## Build

```sh
go test -race ./...
go vet ./...
GOOS=windows GOARCH=amd64 go build -trimpath -ldflags "-s -w -X main.Version=0.1.0" -o dist/settle-connector.exe .
```

The output is about 6 MB and needs no runtime. On a normal machine, `go mod download` checks
`go.sum` against sum.golang.org. In the environment this was written in, the checksum database was
unreachable, so run `go mod verify` once before the first release.

## Not done yet (before customers get it)

- **Windows service.** For now it's `run` in a console. Next is
  `golang.org/x/sys/windows/svc`, installed as _Settle Swiftly Connector_, running as LocalService,
  set to automatic start and to restart on failure. Credential Manager entries are per user, so
  under LocalService the token store should switch to a DPAPI-encrypted file in `%ProgramData%`.
- **Installer.** An MSI (WiX v4) that installs the service and opens a small pairing window, so
  nobody types into a console.
- **Code signing.** An Authenticode certificate, preferably EV so SmartScreen doesn't warn, applied
  with `signtool sign /fd SHA256 /tr <timestamp url> /td SHA256`. Unsigned builds will be quarantined
  by Defender on many office PCs.
- **Auto-update.** Report the version in `hello`. The app can then tell an owner when it's out of
  date. Self-update can come later.
