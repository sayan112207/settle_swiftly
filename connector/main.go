// The Settle Swiftly connector for TallyPrime.
//
// It runs on the PC where Tally runs. It talks to Tally only on this computer
// (http://127.0.0.1:9000 by default) and to Settle Swiftly over one outbound,
// encrypted WebSocket, so no firewall port is opened. It holds no business
// logic: the server decides what to ask Tally, and the connector passes the
// request and the reply through.
//
//	settle-connector pair ABCD-EFGH   pair with a code from Settings → Integrations → Tally
//	settle-connector run              stay connected (what the installed service runs)
//	settle-connector check            check that Tally can be reached
//	settle-connector unpair           forget the device token
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"log"
	"os"
	"os/signal"
	"strings"
	"syscall"
)

func main() {
	logger := log.New(os.Stderr, "settle-connector: ", log.LstdFlags)
	if len(os.Args) < 2 {
		usage()
		os.Exit(2)
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	cfg, err := LoadConfig()
	if err != nil {
		logger.Fatal(err)
	}
	store := newTokenStore()

	flags := flag.NewFlagSet(os.Args[1], flag.ExitOnError)
	api := flags.String("api", "", "Settle Swiftly's address (default "+DefaultAPIURL+")")
	port := flags.Int("tally-port", 0, "Tally's HTTP port (default 9000)")
	_ = flags.Parse(os.Args[2:])
	if *api != "" {
		cfg.APIURL = *api
	}
	if *port != 0 {
		cfg.TallyPort = *port
	}

	switch os.Args[1] {
	case "pair":
		code := strings.Join(flags.Args(), "")
		if code == "" {
			logger.Fatal("give the pairing code from Settings → Integrations → Tally")
		}
		if _, err := Pair(ctx, cfg, store, code); err != nil {
			logger.Fatal(err)
		}
		fmt.Println("Paired. Run `settle-connector run`, or start the Settle Swiftly Connector service.")
	case "run":
		if cfg.GatewayURL == "" {
			logger.Fatal("not paired yet: run `settle-connector pair <code>` first")
		}
		_ = SaveConfig(cfg)
		err := RunForever(ctx, func() (*Session, error) {
			token, err := store.Load()
			if err != nil || token == "" {
				return nil, errors.New("no device token stored: pair again")
			}
			return &Session{Config: cfg, Token: token, Tally: NewTallyClient(cfg), Logger: logger}, nil
		}, logger)
		if errors.Is(err, errRevoked) {
			_ = store.Delete()
		}
		if err != nil && !errors.Is(err, context.Canceled) {
			logger.Fatal(err)
		}
	case "check":
		tally := NewTallyClient(cfg)
		if tally.Reachable(ctx) {
			fmt.Printf("TallyPrime is answering on port %d.\n", cfg.TallyPort)
			return
		}
		fmt.Printf("Nothing is answering on port %d. In TallyPrime: F1 Help → Settings → Connectivity → Client/Server configuration, set \"TallyPrime acts as\" to Both or Server, enable ODBC, and check the port. Keep a company open.\n", cfg.TallyPort)
		os.Exit(1)
	case "unpair":
		if err := store.Delete(); err != nil {
			logger.Fatal(err)
		}
		cfg.GatewayURL, cfg.ConnectionID = "", ""
		if err := SaveConfig(cfg); err != nil {
			logger.Fatal(err)
		}
		fmt.Println("Unpaired. Disconnect it in Settings too, if it's still listed there.")
	case "version":
		fmt.Println(Version)
	default:
		usage()
		os.Exit(2)
	}
}

func usage() {
	fmt.Fprintln(os.Stderr, "usage: settle-connector pair <code> | run | check | unpair | version  [--api URL] [--tally-port N]")
}
