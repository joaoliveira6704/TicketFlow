package routes

import (
	"net/http"
	"testing"

	"github.com/gin-gonic/gin"

	"github.com/joaoliveira6704/TicketFlow/services/orders/internal/handlers"
)

func TestRegisterWiresOrderRoutes(t *testing.T) {
	gin.SetMode(gin.TestMode)
	router := gin.New()
	Register(router, &handlers.OrderHandler{})

	want := map[string]bool{
		http.MethodGet + " /api/orders":        true,
		http.MethodGet + " /api/orders/stats":  true,
		http.MethodGet + " /api/orders/:id":    true,
		http.MethodPost + " /api/orders":       true,
		http.MethodDelete + " /api/orders/:id": true,
		http.MethodGet + " /health":            true,
	}

	for _, route := range router.Routes() {
		delete(want, route.Method+" "+route.Path)
	}
	for missing := range want {
		t.Errorf("route %s is not registered", missing)
	}
}
