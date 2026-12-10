package main

import (
	"context"
	"log"

	"github.com/gin-gonic/gin"

	"github.com/joaoliveira6704/TicketFlow/services/tickets/internal/config"
	"github.com/joaoliveira6704/TicketFlow/services/tickets/internal/handlers"
	"github.com/joaoliveira6704/TicketFlow/services/tickets/internal/models"
	"github.com/joaoliveira6704/TicketFlow/services/tickets/internal/routes"
	"github.com/joaoliveira6704/TicketFlow/services/tickets/internal/services"
)

func main() {
	ctx := context.Background()
	cfg := config.Load()

	pool, err := config.NewPool(ctx, cfg.DatabaseURL)
	if err != nil {
		log.Fatalf("tickets service: %v", err)
	}
	defer pool.Close()

	model := models.NewTicketModel(pool)
	service := services.NewTicketService(model)
	handler := handlers.NewTicketHandler(service)

	router := gin.Default()
	routes.Register(router, handler)

	log.Printf("tickets service listening on :%s", cfg.Port)
	if err := router.Run(":" + cfg.Port); err != nil {
		log.Fatal(err)
	}
}
