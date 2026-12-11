package handlers

import (
	"errors"
	"net/http"

	"github.com/gin-gonic/gin"

	"github.com/joaoliveira6704/TicketFlow/services/tickets/internal/models"
	"github.com/joaoliveira6704/TicketFlow/services/tickets/internal/services"
)

type TicketHandler struct {
	service *services.TicketService
}

func NewTicketHandler(s *services.TicketService) *TicketHandler {
	return &TicketHandler{service: s}
}

func (h *TicketHandler) ListMine(c *gin.Context) {
	userID := c.GetHeader("X-User-Id")
	if userID == "" {
		writeError(c, http.StatusUnauthorized, "UNAUTHORIZED", "Missing user identity")
		return
	}

	tickets, err := h.service.ListByUser(c.Request.Context(), userID)
	if err != nil {
		writeError(c, http.StatusInternalServerError, "INTERNAL", "Internal server error")
		return
	}

	c.JSON(http.StatusOK, tickets)
}

func (h *TicketHandler) GetByCode(c *gin.Context) {
	ticket, err := h.service.GetByCode(c.Request.Context(), c.Param("code"))
	if err != nil {
		if errors.Is(err, models.ErrNotFound) {
			writeError(c, http.StatusNotFound, "NOT_FOUND", "Ticket not found")
			return
		}
		writeError(c, http.StatusInternalServerError, "INTERNAL", "Internal server error")
		return
	}

	c.JSON(http.StatusOK, ticket)
}

func (h *TicketHandler) Validate(c *gin.Context) {
	ticket, err := h.service.Validate(c.Request.Context(), c.Param("code"))
	if err != nil {
		switch {
		case errors.Is(err, models.ErrConflict):
			writeError(c, http.StatusConflict, "TICKET_ALREADY_USED", "Ticket is not valid")
		case errors.Is(err, models.ErrNotFound):
			writeError(c, http.StatusNotFound, "NOT_FOUND", "Ticket not found")
		default:
			writeError(c, http.StatusInternalServerError, "INTERNAL", "Internal server error")
		}
		return
	}

	c.JSON(http.StatusOK, ticket)
}

func writeError(c *gin.Context, status int, code, message string) {
	c.JSON(status, gin.H{"error": gin.H{"code": code, "message": message}})
}
