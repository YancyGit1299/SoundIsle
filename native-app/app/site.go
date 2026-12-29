//go:build !soundnative

package main

import "embed"

//go:embed web/*
var site embed.FS
