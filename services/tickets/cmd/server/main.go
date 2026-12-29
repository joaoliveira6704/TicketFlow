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

	"github.com/joaoliveira6704/TicketFlow/services/tickets/internal/config"
	"github.com/joaoliveira6704/TicketFlow/services/tickets/internal/handlers"
	"github.com/joaoliveira6704/TicketFlow/services/tickets/internal/messaging"
	"github.com/joaoliveira6704/TicketFlow/services/tickets/internal/models"
	"github.com/joaoliveira6704/TicketFlow/services/tickets/internal/routes"
	"github.com/joaoliveira6704/TicketFlow/services/tickets/internal/services"
)

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	cfg := config.Load()

	pool, err := config.NewPool(ctx, cfg.DatabaseURL)
	if err != nil {
		log.Fatalf("tickets service: %v", err)
	}
	defer pool.Close()

	model := models.NewTicketModel(pool)
	service := services.NewTicketService(model)
	handler := handlers.NewTicketHandler(service)

	// Issue and cancel tickets when orders change. Runs apart from the REST API,
	// which keeps working while the broker is down.
	messagingDone := make(chan struct{})
	go func() {
		defer close(messagingDone)
		if cfg.RabbitMQURL == "" {
			log.Print("tickets service: RABBITMQ_URL is not set, running without messaging")
			return
		}
		messaging.Run(ctx, cfg.RabbitMQURL, service)
	}()

	router := gin.Default()
	routes.Register(router, handler)

	srv := &http.Server{
		Addr:              ":" + cfg.Port,
		Handler:           router,
		ReadHeaderTimeout: 10 * time.Second,
	}

	errCh := make(chan error, 1)
	go func() {
		log.Printf("tickets service listening on :%s", cfg.Port)
		errCh <- srv.ListenAndServe()
	}()

	select {
	case <-ctx.Done():
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if err := srv.Shutdown(shutdownCtx); err != nil {
			log.Printf("tickets service shutdown: %v", err)
		}
		select {
		case <-messagingDone:
		case <-shutdownCtx.Done():
		}
	case err := <-errCh:
		if err != nil && !errors.Is(err, http.ErrServerClosed) {
			log.Fatalf("tickets service: %v", err)
		}
	}
}
