// Package correlation carries the correlation id of a request or message
// through the layers, so logs and published events can be tied together.
package correlation

import (
	"context"
	"crypto/rand"

	"github.com/rs/zerolog/log"
)

type contextKey struct{}

// With returns a context carrying id, or a new id when it is empty. Every line
// logged with log.Ctx(ctx) then has the correlationId.
func With(ctx context.Context, id string) context.Context {
	if id == "" {
		id = rand.Text()
	}
	logger := log.With().Str("correlationId", id).Logger()
	return context.WithValue(logger.WithContext(ctx), contextKey{}, id)
}

// ID returns the correlation id in ctx, or an empty string.
func ID(ctx context.Context) string {
	id, _ := ctx.Value(contextKey{}).(string)
	return id
}
