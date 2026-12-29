package middlewares

import (
	"github.com/gin-gonic/gin"

	"github.com/joaoliveira6704/TicketFlow/services/tickets/internal/correlation"
)

const correlationHeader = "X-Correlation-Id"

// Correlation reads X-Correlation-Id (or creates one), returns it in the
// response and stores it in the request context for the events we publish.
func Correlation() gin.HandlerFunc {
	return func(c *gin.Context) {
		ctx := correlation.With(c.Request.Context(), c.GetHeader(correlationHeader))
		c.Request = c.Request.WithContext(ctx)
		c.Header(correlationHeader, correlation.ID(ctx))
		c.Next()
	}
}
