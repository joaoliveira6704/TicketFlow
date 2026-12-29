import { Router } from 'express';
import authRoutes from './auth.routes.js';
import userRoutes from './user.routes.js';

const router = Router();

// /auth first, so "auth" is never matched as a user id
router.use('/api/users/auth', authRoutes);
router.use('/api/users', userRoutes);

export default router;
