import express from 'express';
import multer from 'multer';
import { adminLoginRequired } from '../middlewares/auth';
import { listAdmissionDataService, uploadAdmissionDataService } from '../services/admission/admissionDataService';
import { feedbackSummaryService } from '../services/careerReport/careerReportService';

/* Admission data (admins).
   GET  /admission-data                       universities with a ranking or demand on record
   POST /admission-data/upload?confirm=1      multipart "file": the research spreadsheet (.xlsx)
                                              without confirm=1 it only returns a preview
   GET  /admission-data/report-feedback       how students rate their career reports */
const router = express.Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 15 * 1024 * 1024 } });

const send = async (res: express.Response, next: express.NextFunction, p: Promise<{ status?: number } & Record<string, any>>) => {
  try {
    const out = await p;
    res.status(out.status || 200).json(out);
  } catch (e) {
    next(e);
  }
};

router.get('/', adminLoginRequired, (req, res, next) => send(res, next, listAdmissionDataService()));
router.post('/upload', adminLoginRequired, upload.single('file'), (req, res, next) =>
  send(res, next, uploadAdmissionDataService(req.user as any, req.file?.buffer, req.query.confirm === '1'))
);
router.get('/report-feedback', adminLoginRequired, (req, res, next) => send(res, next, feedbackSummaryService()));

export default router;
