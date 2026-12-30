import { Router } from 'express';
import * as paymentController from '../controllers/payment.controller.js';
import { requireUser } from '../middlewares/auth.js';

const router = Router();

router.use(requireUser);

/**
 * @openapi
 * /api/payments:
 *   get:
 *     tags: [Payments]
 *     summary: List the current user's payments, newest first
 *     responses:
 *       200:
 *         description: Payments of the current user
 *         content:
 *           application/json:
 *             schema:
 *               type: array
 *               items: { $ref: '#/components/schemas/Payment' }
 *       401:
 *         description: Missing user (request did not go through the gateway)
 *         content:
 *           application/json:
 *             schema: { $ref: '#/components/schemas/Error' }
 */
router.get('/', paymentController.list);

/**
 * @openapi
 * /api/payments:
 *   post:
 *     tags: [Payments]
 *     summary: Pay an order (simulated)
 *     description: |
 *       The amount is read from Orders. A declined card also answers 201, with `status: failed`.
 *       Test cards: `4242424242424242` approves, `4000000000000002` is declined and
 *       `4000000000009995` has insufficient funds. Any other card, or none, gives a random result.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema: { $ref: '#/components/schemas/PaymentCreate' }
 *     responses:
 *       201:
 *         description: Payment processed. Check `status` for the result.
 *         headers:
 *           Location:
 *             schema: { type: string }
 *         content:
 *           application/json:
 *             schema: { $ref: '#/components/schemas/Payment' }
 *       400:
 *         description: Invalid body
 *         content:
 *           application/json:
 *             schema: { $ref: '#/components/schemas/Error' }
 *       401:
 *         description: Missing user
 *         content:
 *           application/json:
 *             schema: { $ref: '#/components/schemas/Error' }
 *       404:
 *         description: Order not found (or belongs to another user)
 *         content:
 *           application/json:
 *             schema: { $ref: '#/components/schemas/Error' }
 *       409:
 *         description: Order already paid, expired or not pending
 *         content:
 *           application/json:
 *             schema: { $ref: '#/components/schemas/Error' }
 *       503:
 *         description: Orders service is unavailable
 *         content:
 *           application/json:
 *             schema: { $ref: '#/components/schemas/Error' }
 */
router.post('/', paymentController.create);

/**
 * @openapi
 * /api/payments/{id}:
 *   get:
 *     tags: [Payments]
 *     summary: Get one payment of the current user
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200:
 *         description: The payment
 *         content:
 *           application/json:
 *             schema: { $ref: '#/components/schemas/Payment' }
 *       401:
 *         description: Missing user
 *         content:
 *           application/json:
 *             schema: { $ref: '#/components/schemas/Error' }
 *       404:
 *         description: Payment not found (or belongs to another user)
 *         content:
 *           application/json:
 *             schema: { $ref: '#/components/schemas/Error' }
 */
router.get('/:id', paymentController.getById);

export default router;
