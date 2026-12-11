package middlewares

import (
	"net/http"

	"github.com/gin-gonic/gin"
)

const (
	// UserIDKey is the Gin context key holding the authenticated user id.
	UserIDKey = "userId"
	// UserRoleKey is the Gin context key holding the authenticated user role.
	UserRoleKey = "userRole"
)

// Identity reads the headers forwarded by the Traefik forwardAuth middleware.
// Requests without a user id are rejected, so handlers can trust both keys.
func Identity() gin.HandlerFunc {
	return func(c *gin.Context) {
		userID := c.GetHeader("X-User-Id")
		if userID == "" {
			c.AbortWithStatusJSON(http.StatusUnauthorized, gin.H{
				"error": gin.H{"code": "UNAUTHORIZED", "message": "Missing user identity"},
			})
			return
		}

		c.Set(UserIDKey, userID)
		c.Set(UserRoleKey, c.GetHeader("X-User-Role"))
		c.Next()
	}
}
