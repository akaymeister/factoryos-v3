'use strict';

const express = require('express');
const { requireAuth } = require('../middleware/requireAuth');
const { permissionGate } = require('../middleware/permissionGate');
const approvals = require('../services/approvalService');
const { logActivity } = require('../services/activityLogService');

const router = express.Router();
router.use(requireAuth);

function sendError(err, res) {
  if (err instanceof approvals.ApprovalError) {
    return res.status(err.status).json({ error: err.code, message: err.message });
  }
  throw err;
}

router.get('/inbox', async (req, res) => {
  res.json({ items: await approvals.inbox(req.session.userId) });
});

router.get('/flows', permissionGate(['module.admin', 'admin.approvals.view'], 'all'), async (_req, res) => {
  const flows = await approvals.listFlows();
  for (const flow of flows) flow.preview = await approvals.previewFlow(flow);
  res.json({ flows, options: await approvals.flowOptions() });
});

router.put('/flows/:flowKey', permissionGate(['module.admin', 'admin.approvals.manage'], 'all'), async (req, res) => {
  try {
    const flow = await approvals.updateFlow(req.params.flowKey, req.body || {}, req.session.userId);
    await logActivity({
      userId: req.session.userId,
      action: 'admin.approval_flow.updated',
      entityType: 'approval_flow',
      entityId: flow.id,
      moduleKey: 'admin',
      summary: `Onay akışı güncellendi: ${flow.flowKey} (${flow.steps.length} adım)`,
      metadata: { allowSelfApprove: flow.allowSelfApprove, steps: flow.steps },
      ipAddress: req.ip
    });
    flow.preview = await approvals.previewFlow(flow);
    res.json({ flow });
  } catch (err) {
    sendError(err, res);
  }
});

module.exports = router;
