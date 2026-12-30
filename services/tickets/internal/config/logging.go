package config

import (
	"os"
	"time"

	"github.com/rs/zerolog"
	"github.com/rs/zerolog/log"
)

// SetupLogging makes every log line a JSON object on stdout with the fields all
// services share (see .agents/conventions.md). An unknown level means info.
func SetupLogging(level string) {
	zerolog.TimestampFieldName = "timestamp"
	zerolog.TimeFieldFormat = time.RFC3339Nano
	parsed, err := zerolog.ParseLevel(level)
	if err != nil {
		parsed = zerolog.InfoLevel
	}
	log.Logger = zerolog.New(os.Stdout).Level(parsed).With().Timestamp().Str("service", "tickets").Logger()
	zerolog.DefaultContextLogger = &log.Logger
}
