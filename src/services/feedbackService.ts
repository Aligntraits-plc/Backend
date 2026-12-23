import { db } from '../config/db';

const prisma = db; // one shared connection for the whole server (23 Dec 2026)

interface CreateFeedbackInput {
  isSatisfied: boolean;
  suggestion?: string;
  emailAddress: string;
}

export const createFeedback = async ({
  isSatisfied,
  suggestion,
  emailAddress,
}: CreateFeedbackInput) => {
  return await prisma.feedback.create({
    data: {
      isSatisfied,
      suggestion: suggestion || null,
      emailAddress,
    },
  });
};
