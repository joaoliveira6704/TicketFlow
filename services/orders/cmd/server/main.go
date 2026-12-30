package main

import (
	"context"
	"errors"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/rs/zerolog/log"

	"github.com/joaoliveira6704/TicketFlow/services/orders/internal/clients"
	"github.com/joaoliveira6704/TicketFlow/services/orders/internal/config"
	"github.com/joaoliveira6704/TicketFlow/services/orders/internal/handlers"
	"github.com/joaoliveira6704/TicketFlow/services/orders/internal/messaging"
	"github.com/joaoliveira6704/TicketFlow/services/orders/internal/models"
	"github.com/joaoliveira6704/TicketFlow/services/orders/internal/routes"
	"github.com/joaoliveira6704/TicketFlow/services/orders/internal/services"
)

func main() {
	// "-healthcheck" is what Docker runs: the scratch image has no shell or wget
	if len(os.Args) > 1 && os.Args[1] == "-healthcheck" {
		os.Exit(healthcheck(config.Load().Port))
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	cfg := config.Load()
	config.SetupLogging(cfg.LogLevel)

	pool, err := config.NewPool(ctx, cfg.DatabaseURL)
	if err != nil {
		log.Fatal().Err(err).Msg("service failed")
	}
	defer pool.Close()

	model := models.NewOrderModel(pool)
	service := services.NewOrderService(model, clients.NewEvents(cfg.EventsURL))
	handler := handlers.NewOrderHandler(service)

	// Release seats of reservations that were never paid, in every replica.
	go service.RunExpiryWorker(ctx, services.ExpiryInterval)
	go service.RunSeatReleaser(ctx, services.ReleaseInterval)

	// Publish order.* and react to payment.*. Runs apart from the REST API,
	// which keeps working while the broker is down.
	messagingDone := make(chan struct{})
	go func() {
		defer close(messagingDone)
		if cfg.RabbitMQURL == "" {
			log.Warn().Msg("RABBITMQ_URL is not set, running without messaging")
			return
		}
		messaging.Run(ctx, cfg.RabbitMQURL, service)
	}()

	router := gin.New()
	routes.Register(router, handler)

	srv := &http.Server{
		Addr:              ":" + cfg.Port,
		Handler:           router,
		ReadHeaderTimeout: 10 * time.Second,
	}

	errCh := make(chan error, 1)
	go func() {
		log.Info().Str("port", cfg.Port).Msg("service listening")
		errCh <- srv.ListenAndServe()
	}()

	select {
	case <-ctx.Done():
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if err := srv.Shutdown(shutdownCtx); err != nil {
			log.Error().Err(err).Msg("shutdown failed")
		}
		select {
		case <-messagingDone:
		case <-shutdownCtx.Done():
		}
	case err := <-errCh:
		if err != nil && !errors.Is(err, http.ErrServerClosed) {
			log.Fatal().Err(err).Msg("service failed")
		}
	}
}

// healthcheck returns the exit code Docker expects: 0 healthy, 1 unhealthy.
func healthcheck(port string) int {
	client := http.Client{Timeout: 2 * time.Second}
	res, err := client.Get("http://127.0.0.1:" + port + "/health")
	if err != nil {
		return 1
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return 1
	}
	return 0
}
