package config

import "os"

// Config holds the runtime configuration read from environment variables.
type Config struct {
	Port        string
	DatabaseURL string
	RabbitMQURL string
	EventsURL   string
	JWTSecret   string
	LogLevel    string
}

// Load reads configuration from the environment, applying development defaults.
func Load() Config {
	return Config{
		Port:        getEnv("PORT", "8080"),
		DatabaseURL: getEnv("DATABASE_URL", ""),
		RabbitMQURL: getEnv("RABBITMQ_URL", ""),
		EventsURL:   getEnv("EVENTS_URL", "http://events:3000"),
		JWTSecret:   getEnv("JWT_SECRET", ""),
		LogLevel:    getEnv("LOG_LEVEL", "info"),
	}
}

func getEnv(key, fallback string) string {
	if value, ok := os.LookupEnv(key); ok && value != "" {
		return value
	}
	return fallback
}
