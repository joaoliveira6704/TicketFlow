// Public routes: the gateway does not check a token for /api/users/auth/*.
import { Router } from 'express';
import * as authController from '../controllers/auth.controller.js';

const router = Router();

router.post('/register', authController.register);
router.post('/login', authController.login);
router.get('/verify', authController.verify);

export default router;
