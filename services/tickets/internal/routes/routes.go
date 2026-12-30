package routes

import (
	"github.com/gin-gonic/gin"

	"github.com/joaoliveira6704/TicketFlow/services/tickets/internal/handlers"
	"github.com/joaoliveira6704/TicketFlow/services/tickets/internal/middlewares"
)

func Register(r *gin.Engine, h *handlers.TicketHandler) {
	// outside /api: used by Docker/Swarm health checks
	r.GET("/health", func(c *gin.Context) {
		c.JSON(200, gin.H{"status": "ok"})
	})

	api := r.Group("/api") // /api
	// Every ticket endpoint needs the identity forwarded by the gateway.
	tickets := api.Group("/tickets", middlewares.Correlation(), middlewares.Logger(), middlewares.Recovery(), middlewares.Identity()) // /api/tickets
	{
		tickets.GET("", h.ListMine)                  // GET   /api/tickets (my tickets)
		tickets.GET("/:code", h.GetByCode)           // GET   /api/tickets/{code}
		tickets.PATCH("/:code", h.Update)            // PATCH /api/tickets/{code} (holder name)
		tickets.DELETE("/:code", h.Delete)           // DELETE /api/tickets/{code} (used or cancelled)
		tickets.PATCH("/:code/validate", h.Validate) // PATCH /api/tickets/{code}/validate
	}
}
