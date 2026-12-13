import { listVersions, updateDocument } from '@askmydoc/db';
import { RenameDocumentBody, SetDocumentStateBody } from '@askmydoc/shared';
import { sendError } from '../middleware/error-handler';
import { documentRoute } from './route-errors';
import { toDocumentDetail } from './document-detail';
import { notFound, uuidParam } from './params';

const UpdateDocumentBody = RenameDocumentBody.partial().extend(
  SetDocumentStateBody.partial().shape,
);

export function updateDocumentRoute() {
  return documentRoute(async (req, res) => {
    const { userId } = req;
    const documentId = uuidParam(req, 'id');
    const body = UpdateDocumentBody.safeParse(req.body ?? {});
    if (!body.success || (body.data.title === undefined && body.data.state === undefined)) {
      return sendError(
        res,
        400,
        'validation',
        'Send a title of 1 to 200 characters, a state of active or disabled, or both',
      );
    }
    const document = await updateDocument(userId, documentId, body.data);
    if (!document) throw notFound();
    res.json(toDocumentDetail(document, await listVersions(userId, documentId)));
  });
}
