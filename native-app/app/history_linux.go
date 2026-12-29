package main

import "errors"

// The Linux service does not provide the Windows profile manager.
func protectHistory([]byte) ([]byte, error)   { return nil, errors.New("Windows only") }
func unprotectHistory([]byte) ([]byte, error) { return nil, errors.New("Windows only") }
