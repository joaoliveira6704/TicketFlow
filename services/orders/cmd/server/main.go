package main

import (
	"context"
	"errors"
	"log"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/gin-gonic/gin"

	"github.com/joaoliveira6704/TicketFlow/services/orders/internal/config"
	"github.com/joaoliveira6704/TicketFlow/services/orders/internal/handlers"
	"github.com/joaoliveira6704/TicketFlow/services/orders/internal/models"
	"github.com/joaoliveira6704/TicketFlow/services/orders/internal/routes"
	"github.com/joaoliveira6704/TicketFlow/services/orders/internal/services"
)

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	cfg := config.Load()

	pool, err := config.NewPool(ctx, cfg.DatabaseURL)
	if err != nil {
		log.Fatalf("orders service: %v", err)
	}
	defer pool.Close()

	model := models.NewOrderModel(pool)
	service := services.NewOrderService(model)
	handler := handlers.NewOrderHandler(service)

	// Release seats of reservations that were never paid, in every replica.
	go service.RunExpiryWorker(ctx, services.ExpiryInterval)

	router := gin.Default()
	routes.Register(router, handler)

	srv := &http.Server{
		Addr:              ":" + cfg.Port,
		Handler:           router,
		ReadHeaderTimeout: 10 * time.Second,
	}

	errCh := make(chan error, 1)
	go func() {
		log.Printf("orders service listening on :%s", cfg.Port)
		errCh <- srv.ListenAndServe()
	}()

	select {
	case <-ctx.Done():
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if err := srv.Shutdown(shutdownCtx); err != nil {
			log.Printf("orders service shutdown: %v", err)
		}
	case err := <-errCh:
		if err != nil && !errors.Is(err, http.ErrServerClosed) {
			log.Fatalf("orders service: %v", err)
		}
	}
}
