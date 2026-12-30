package handlers_test

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/gin-gonic/gin"

	"github.com/joaoliveira6704/TicketFlow/services/tickets/internal/handlers"
	"github.com/joaoliveira6704/TicketFlow/services/tickets/internal/models"
	"github.com/joaoliveira6704/TicketFlow/services/tickets/internal/routes"
	"github.com/joaoliveira6704/TicketFlow/services/tickets/internal/services"
)

// store answers every lookup with a ticket of the user "owner". The embedded
// interface panics if a test reaches a method it should not.
type store struct {
	services.TicketStore
	validated int
}

func (s *store) FindByCode(context.Context, string) (*models.Ticket, error) {
	return &models.Ticket{Code: "TF-1", UserID: "owner"}, nil
}

func (s *store) Validate(context.Context, string) (*models.Ticket, error) {
	s.validated++
	return &models.Ticket{Code: "TF-1", UserID: "owner", Status: models.TicketUsed}, nil
}

func TestWhoCanReadAndValidate(t *testing.T) {
	gin.SetMode(gin.TestMode)
	cases := []struct {
		name, method, path, userID, role string
		want, validated                  int
	}{
		{"anonymous reads", http.MethodGet, "/api/tickets/TF-1", "", "", 401, 0},
		{"owner reads", http.MethodGet, "/api/tickets/TF-1", "owner", "customer", 200, 0},
		{"another customer reads", http.MethodGet, "/api/tickets/TF-1", "other", "customer", 404, 0},
		{"organizer reads", http.MethodGet, "/api/tickets/TF-1", "other", "organizer", 200, 0},
		{"anonymous validates", http.MethodPatch, "/api/tickets/TF-1/validate", "", "", 401, 0},
		{"owner validates", http.MethodPatch, "/api/tickets/TF-1/validate", "owner", "customer", 403, 0},
		{"organizer validates", http.MethodPatch, "/api/tickets/TF-1/validate", "other", "organizer", 200, 1},
		{"admin validates", http.MethodPatch, "/api/tickets/TF-1/validate", "other", "admin", 200, 1},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			tickets := &store{}
			router := gin.New()
			routes.Register(router, handlers.NewTicketHandler(services.NewTicketService(tickets)))

			req := httptest.NewRequest(tc.method, tc.path, nil)
			if tc.userID != "" {
				req.Header.Set("X-User-Id", tc.userID)
				req.Header.Set("X-User-Role", tc.role)
			}
			res := httptest.NewRecorder()
			router.ServeHTTP(res, req)
			if res.Code != tc.want || tickets.validated != tc.validated {
				t.Fatalf("status = %d, validated = %d, want %d and %d", res.Code, tickets.validated, tc.want, tc.validated)
			}
		})
	}
}
