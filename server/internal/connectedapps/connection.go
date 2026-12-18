package connectedapps

import (
	"errors"
	"strings"
)

var ErrConnectionNotFound = errors.New("connectedapps: connection not found")
var ErrToolkitNotSupported = errors.New("connectedapps: app not supported")

func SafeReturnPath(p string) bool {
	if p == "" || len(p) > 512 || !strings.HasPrefix(p, "/") {
		return false
	}
	if strings.HasPrefix(p, "//") || strings.HasPrefix(p, "/\\") {
		return false
	}
	for _, r := range p {
		if r < 0x20 || r == 0x7f || r == '\\' {
			return false
		}
	}
	return true
}
