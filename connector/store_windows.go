//go:build windows

package main

import (
	"errors"
	"syscall"
	"unsafe"
)

// Windows Credential Manager through advapi32, with the standard library only.
// The token is stored as a generic credential, persisted for this machine.

var (
	advapi32       = syscall.NewLazyDLL("advapi32.dll")
	procCredWriteW = advapi32.NewProc("CredWriteW")
	procCredReadW  = advapi32.NewProc("CredReadW")
	procCredDelete = advapi32.NewProc("CredDeleteW")
	procCredFree   = advapi32.NewProc("CredFree")
)

const (
	credTypeGeneric         = 1
	credPersistLocalMachine = 2
	errorNotFound           = syscall.Errno(1168) // ERROR_NOT_FOUND
)

// credential mirrors CREDENTIALW.
type credential struct {
	Flags              uint32
	Type               uint32
	TargetName         *uint16
	Comment            *uint16
	LastWritten        syscall.Filetime
	CredentialBlobSize uint32
	CredentialBlob     *byte
	Persist            uint32
	AttributeCount     uint32
	Attributes         uintptr
	TargetAlias        *uint16
	UserName           *uint16
}

type winStore struct{}

func newTokenStore() TokenStore { return winStore{} }

// Load returns "" when no token is stored.
func (winStore) Load() (string, error) {
	target, err := syscall.UTF16PtrFromString(credentialTarget())
	if err != nil {
		return "", err
	}
	var cred *credential
	ok, _, callErr := procCredReadW.Call(uintptr(unsafe.Pointer(target)), credTypeGeneric, 0, uintptr(unsafe.Pointer(&cred)))
	if ok == 0 {
		if errors.Is(callErr, errorNotFound) {
			return "", nil
		}
		return "", callErr
	}
	defer procCredFree.Call(uintptr(unsafe.Pointer(cred)))
	blob := unsafe.Slice(cred.CredentialBlob, cred.CredentialBlobSize)
	return string(blob), nil
}

func (winStore) Save(token string) error {
	target, err := syscall.UTF16PtrFromString(credentialTarget())
	if err != nil {
		return err
	}
	blob := []byte(token)
	cred := credential{
		Type:               credTypeGeneric,
		TargetName:         target,
		CredentialBlobSize: uint32(len(blob)),
		CredentialBlob:     &blob[0],
		Persist:            credPersistLocalMachine,
	}
	ok, _, callErr := procCredWriteW.Call(uintptr(unsafe.Pointer(&cred)), 0)
	if ok == 0 {
		return callErr
	}
	return nil
}

func (winStore) Delete() error {
	target, err := syscall.UTF16PtrFromString(credentialTarget())
	if err != nil {
		return err
	}
	ok, _, callErr := procCredDelete.Call(uintptr(unsafe.Pointer(target)), credTypeGeneric, 0)
	if ok == 0 && !errors.Is(callErr, errorNotFound) {
		return callErr
	}
	return nil
}
