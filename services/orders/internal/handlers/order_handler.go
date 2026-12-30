package handlers

import (
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/rs/zerolog/log"

	"github.com/joaoliveira6704/TicketFlow/services/orders/internal/middlewares"
	"github.com/joaoliveira6704/TicketFlow/services/orders/internal/models"
	"github.com/joaoliveira6704/TicketFlow/services/orders/internal/services"
)

type OrderHandler struct {
	service *services.OrderService
}

func NewOrderHandler(s *services.OrderService) *OrderHandler {
	return &OrderHandler{service: s}
}

func (h *OrderHandler) List(c *gin.Context) {
	status := models.OrderStatus(c.Query("status"))
	if status != "" && !models.IsValidOrderStatus(status) {
		writeError(c, http.StatusBadRequest, "VALIDATION", "Invalid order status")
		return
	}

	orders, err := h.service.List(c.Request.Context(), c.GetString(middlewares.UserIDKey), status)
	if err != nil {
		writeError(c, http.StatusInternalServerError, "INTERNAL", "Internal server error")
		return
	}

	c.JSON(http.StatusOK, orders)
}

func (h *OrderHandler) Get(c *gin.Context) {
	var uri OrderURI
	if err := c.ShouldBindUri(&uri); err != nil {
		writeError(c, http.StatusBadRequest, "VALIDATION", "Invalid order id")
		return
	}

	order, err := h.service.GetByID(c.Request.Context(), uri.ID, c.GetString(middlewares.UserIDKey))
	if err != nil {
		writeServiceError(c, err)
		return
	}

	c.JSON(http.StatusOK, order)
}

func (h *OrderHandler) Create(c *gin.Context) {
	var req CreateOrderRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		writeError(c, http.StatusBadRequest, "VALIDATION", err.Error())
		return
	}

	input := services.CreateInput{EventID: req.EventID, Items: make([]services.CreateItemInput, 0, len(req.Items))}
	for _, item := range req.Items {
		input.Items = append(input.Items, services.CreateItemInput{
			TicketTypeID: item.TicketTypeID,
			Quantity:     item.Quantity,
		})
	}

	order, err := h.service.Create(
		c.Request.Context(),
		c.GetString(middlewares.UserIDKey),
		input,
		time.Now().UTC(),
	)
	if err != nil {
		writeServiceError(c, err)
		return
	}

	c.Header("Location", "/api/orders/"+order.ID)
	c.JSON(http.StatusCreated, order)
}

// Update changes the invoice details. Seats and prices can't change: cancel and reserve again.
func (h *OrderHandler) Update(c *gin.Context) {
	var uri OrderURI
	if err := c.ShouldBindUri(&uri); err != nil {
		writeError(c, http.StatusBadRequest, "VALIDATION", "Invalid order id")
		return
	}
	var req UpdateOrderRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		writeError(c, http.StatusBadRequest, "VALIDATION", err.Error())
		return
	}
	if req.BillingName == nil && req.BillingTaxID == nil {
		writeError(c, http.StatusBadRequest, "VALIDATION", "Send billingName, billingTaxId or both")
		return
	}

	order, err := h.service.Update(c.Request.Context(), uri.ID, c.GetString(middlewares.UserIDKey),
		models.OrderChanges{BillingName: req.BillingName, BillingTaxID: req.BillingTaxID})
	if err != nil {
		writeServiceError(c, err)
		return
	}

	c.JSON(http.StatusOK, order)
}

func (h *OrderHandler) Cancel(c *gin.Context) {
	var uri OrderURI
	if err := c.ShouldBindUri(&uri); err != nil {
		writeError(c, http.StatusBadRequest, "VALIDATION", "Invalid order id")
		return
	}

	err := h.service.Cancel(c.Request.Context(), uri.ID, c.GetString(middlewares.UserIDKey))
	if err != nil {
		writeServiceError(c, err)
		return
	}

	c.Status(http.StatusNoContent)
}

func (h *OrderHandler) Stats(c *gin.Context) {
	role := strings.ToLower(c.GetString(middlewares.UserRoleKey))
	if role != "organizer" && role != "admin" {
		writeError(c, http.StatusForbidden, "FORBIDDEN", "Only organizers can see sales stats")
		return
	}

	var query StatsQuery
	if err := c.ShouldBindQuery(&query); err != nil {
		writeError(c, http.StatusBadRequest, "VALIDATION", "eventId is required and must be a UUID")
		return
	}

	stats, err := h.service.Stats(c.Request.Context(), query.EventID)
	if err != nil {
		writeError(c, http.StatusInternalServerError, "INTERNAL", "Internal server error")
		return
	}

	c.JSON(http.StatusOK, stats)
}

func writeServiceError(c *gin.Context, err error) {
	switch {
	case errors.Is(err, models.ErrValidation):
		writeError(c, http.StatusBadRequest, "VALIDATION", "Invalid order")
	case errors.Is(err, models.ErrDuplicateItem):
		writeError(c, http.StatusBadRequest, "DUPLICATE_ITEM", "Each ticket type may appear only once")
	case errors.Is(err, models.ErrNotFound):
		writeError(c, http.StatusNotFound, "NOT_FOUND", "Order not found")
	case errors.Is(err, models.ErrConflict):
		writeError(c, http.StatusConflict, "CONFLICT", "Only pending or confirmed orders can be changed or cancelled")
	case errors.Is(err, models.ErrCancellationClosed):
		writeError(c, http.StatusConflict, "CANCELLATION_CLOSED", "The deadline to cancel this order has passed")
	case errors.Is(err, models.ErrSoldOut):
		writeError(c, http.StatusConflict, "SOLD_OUT", "Not enough seats available")
	case errors.Is(err, models.ErrEventNotOnSale):
		writeError(c, http.StatusConflict, "EVENT_NOT_ON_SALE", "The event does not exist or is not on sale")
	case errors.Is(err, models.ErrTicketTypeNotFound):
		writeError(c, http.StatusNotFound, "TICKET_TYPE_NOT_FOUND", "Ticket type not found in this event")
	case errors.Is(err, models.ErrEventsUnavailable):
		log.Ctx(c.Request.Context()).Error().Err(err).Msg("could not reserve seats")
		writeError(c, http.StatusServiceUnavailable, "EVENTS_UNAVAILABLE", "Events service is unavailable, try again later")
	default:
		log.Ctx(c.Request.Context()).Error().Err(err).Msg("unhandled error")
		writeError(c, http.StatusInternalServerError, "INTERNAL", "Internal server error")
	}
}

func writeError(c *gin.Context, status int, code, message string) {
	c.JSON(status, gin.H{"error": gin.H{"code": code, "message": message}})
}
