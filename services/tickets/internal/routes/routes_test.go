package routes

import (
	"net/http"
	"testing"

	"github.com/gin-gonic/gin"

	"github.com/joaoliveira6704/TicketFlow/services/tickets/internal/handlers"
)

func TestRegisterWiresTicketRoutes(t *testing.T) {
	gin.SetMode(gin.TestMode)
	router := gin.New()
	Register(router, &handlers.TicketHandler{})

	want := map[string]bool{
		http.MethodGet + " /api/tickets":                  true,
		http.MethodGet + " /api/tickets/:code":            true,
		http.MethodPatch + " /api/tickets/:code/validate": true,
		http.MethodGet + " /health":                       true,
	}

	for _, route := range router.Routes() {
		delete(want, route.Method+" "+route.Path)
	}
	for missing := range want {
		t.Errorf("route %s is not registered", missing)
	}
}
