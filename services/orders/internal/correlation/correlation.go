// Package correlation carries the correlation id of a request or message
// through the layers, so logs and published events can be tied together.
package correlation

import (
	"context"
	"crypto/rand"
)

type contextKey struct{}

// With returns a context carrying id, or a new id when it is empty.
func With(ctx context.Context, id string) context.Context {
	if id == "" {
		id = rand.Text()
	}
	return context.WithValue(ctx, contextKey{}, id)
}

// ID returns the correlation id in ctx, or an empty string.
func ID(ctx context.Context) string {
	id, _ := ctx.Value(contextKey{}).(string)
	return id
}
