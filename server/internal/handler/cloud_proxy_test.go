package handler

import (
	"context"
	"testing"

	"github.com/multica-ai/multica/server/internal/cloudclient"
)

type fakeCloudProxy struct {
	enabled bool
	req     cloudclient.Request
	resp    *cloudclient.Response
	err     error
	called  bool
}

func (f *fakeCloudProxy) Enabled() bool {
	return f.enabled
}

func (f *fakeCloudProxy) Do(ctx context.Context, req cloudclient.Request) (*cloudclient.Response, error) {
	f.called = true
	f.req = req
	if f.err != nil {
		return nil, f.err
	}
	return f.resp, nil
}

func useCloudProxy(t *testing.T, proxy cloudProxy) {
	t.Helper()

	prevProxy := testHandler.CloudClient
	testHandler.CloudClient = proxy
	t.Cleanup(func() { testHandler.CloudClient = prevProxy })
}
