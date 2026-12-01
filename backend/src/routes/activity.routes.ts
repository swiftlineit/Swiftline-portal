import { Router } from "express";
import { getActivityMetaController, listActivityController } from "../controllers/activity.controller.js";
import { attachUser, requireRole } from "../middleware/auth.middleware.js";

export const activityRouter = Router();

// Activity is an audit surface: administrators only, never HR, finance, or support.
activityRouter.use(attachUser, requireRole("admin"));
activityRouter.get("/", listActivityController);
activityRouter.get("/meta", getActivityMetaController);
