// services/admissionService.ts
import { changedFields, recordCourseChange } from './automation/courseChanges';
import { Prisma, $Enums } from '@prisma/client';
import { DefaultArgs } from '@prisma/client/runtime/library';
import { db } from '../config/db';
import { examsOf, myRecord, saveExamsMerged } from './academicRecordStore';
import {
  AcademicRecordData,
  UpdateCourseAdmissionData,
} from '../types/school-course-types';

// export const updateCourseAdmissionService = async ({
//   id,
//   ExamCountry1,
//   ExamType1,
//   ExamType1Subjects,
//   ExamType1SubGrades,
//   ExamCountry2,
//   ExamType2,
//   ExamType2Subjects,
//   ExamType2SubGrades,
//   ExamCountry3,
//   ExamType3,
//   ExamType3Subjects,
//   ExamType3SubGrades,
//   ExamCountry4,
//   ExamType4,
//   ExamType4Subjects,
//   ExamType4SubGrades,
//   ExamCountry5,
//   ExamType5,
//   ExamType5Subjects,
//   ExamType5SubGrades,
//   ExamCountry6,
//   ExamType6,
//   ExamType6Subjects,
//   ExamType6SubGrades,
//   ExamCountry7,
//   ExamType7,
//   ExamType7Subjects,
//   ExamType7SubGrades,
//   ExamCountry8,
//   ExamType8,
//   ExamType8Subjects,
//   ExamType8SubGrades,
//   ExamCountry9,
//   ExamType9,
//   ExamType9Subjects,
//   ExamType9SubGrades,
//   ExamCountry10,
//   ExamType10,
//   ExamType10Subjects,
//   ExamType10SubGrades,
//   Adminrule1,
//   Adminrule2,
//   Adminrule3,
//   Adminrule4,
//   Adminrule5,
//   userId,
// }: UpdateCourseAdmissionData & { userId: string }) => {
//   try {
//     const existingCourse = await db.course.findUnique({ where: { id } });
//     if (!existingCourse) {
//       return { ok: false, status: 404, message: 'Course not found' };
//     }

//     const stringifyIfArray = (value: any, fallback: any) => {
//       return Array.isArray(value)
//         ? JSON.stringify(value)
//         : value !== undefined
//           ? value
//           : fallback;
//     };

//     // Validation function to check subjects and grades
//     const validateSubjectsAndGrades = (
//       subjects: any,
//       grades: any,
//       examNumber: number
//     ) => {
//       const hasSubjects = subjects !== undefined;
//       const hasGrades = grades !== undefined;

//       // If either is provided, both must be provided
//       if (hasSubjects !== hasGrades) {
//         throw new Error(
//           `ExamType${examNumber}: Both subjects and grades must be provided together`
//         );
//       }

//       // If both are provided, check their lengths match
//       if (hasSubjects && hasGrades) {
//         const subjectsArray = Array.isArray(subjects)
//           ? subjects
//           : JSON.parse(subjects || '[]');
//         const gradesArray = Array.isArray(grades)
//           ? grades
//           : JSON.parse(grades || '[]');

//         if (subjectsArray.length !== gradesArray.length) {
//           throw new Error(
//             `ExamType${examNumber}: Number of subjects (${subjectsArray.length}) does not match number of grades (${gradesArray.length})`
//           );
//         }
//       }
//     };

//     // Validate all exam types
//     validateSubjectsAndGrades(ExamType1Subjects, ExamType1SubGrades, 1);
//     validateSubjectsAndGrades(ExamType2Subjects, ExamType2SubGrades, 2);
//     validateSubjectsAndGrades(ExamType3Subjects, ExamType3SubGrades, 3);
//     validateSubjectsAndGrades(ExamType4Subjects, ExamType4SubGrades, 4);
//     validateSubjectsAndGrades(ExamType5Subjects, ExamType5SubGrades, 5);
//     validateSubjectsAndGrades(ExamType6Subjects, ExamType6SubGrades, 6);
//     validateSubjectsAndGrades(ExamType7Subjects, ExamType7SubGrades, 7);
//     validateSubjectsAndGrades(ExamType8Subjects, ExamType8SubGrades, 8);
//     validateSubjectsAndGrades(ExamType9Subjects, ExamType9SubGrades, 9);
//     validateSubjectsAndGrades(ExamType10Subjects, ExamType10SubGrades, 10);

//     const updatedCourse = await db.course.update({
//       where: { id },
//       data: {
//         ExamCountry1: ExamCountry1 ?? existingCourse.ExamCountry1,
//         ExamType1: ExamType1 ?? existingCourse.ExamType1,
//         ExamType1Subjects: stringifyIfArray(
//           ExamType1Subjects,
//           existingCourse.ExamType1Subjects
//         ),
//         ExamType1SubGrades: stringifyIfArray(
//           ExamType1SubGrades,
//           existingCourse.ExamType1SubGrades
//         ),

//         ExamCountry2: ExamCountry2 ?? existingCourse.ExamCountry2,
//         ExamType2: ExamType2 ?? existingCourse.ExamType2,
//         ExamType2Subjects: stringifyIfArray(
//           ExamType2Subjects,
//           existingCourse.ExamType2Subjects
//         ),
//         ExamType2SubGrades: stringifyIfArray(
//           ExamType2SubGrades,
//           existingCourse.ExamType2SubGrades
//         ),

//         ExamCountry3: ExamCountry3 ?? existingCourse.ExamCountry3,
//         ExamType3: ExamType3 ?? existingCourse.ExamType3,
//         ExamType3Subjects: stringifyIfArray(
//           ExamType3Subjects,
//           existingCourse.ExamType3Subjects
//         ),
//         ExamType3SubGrades: stringifyIfArray(
//           ExamType3SubGrades,
//           existingCourse.ExamType3SubGrades
//         ),

//         ExamCountry4: ExamCountry4 ?? existingCourse.ExamCountry4,
//         ExamType4: ExamType4 ?? existingCourse.ExamType4,
//         ExamType4Subjects: stringifyIfArray(
//           ExamType4Subjects,
//           existingCourse.ExamType4Subjects
//         ),
//         ExamType4SubGrades: stringifyIfArray(
//           ExamType4SubGrades,
//           existingCourse.ExamType4SubGrades
//         ),

//         ExamCountry5: ExamCountry5 ?? existingCourse.ExamCountry5,
//         ExamType5: ExamType5 ?? existingCourse.ExamType5,
//         ExamType5Subjects: stringifyIfArray(
//           ExamType5Subjects,
//           existingCourse.ExamType5Subjects
//         ),
//         ExamType5SubGrades: stringifyIfArray(
//           ExamType5SubGrades,
//           existingCourse.ExamType5SubGrades
//         ),

//         ExamCountry6: ExamCountry6 ?? existingCourse.ExamCountry6,
//         ExamType6: ExamType6 ?? existingCourse.ExamType6,
//         ExamType6Subjects: stringifyIfArray(
//           ExamType6Subjects,
//           existingCourse.ExamType6Subjects
//         ),
//         ExamType6SubGrades: stringifyIfArray(
//           ExamType6SubGrades,
//           existingCourse.ExamType6SubGrades
//         ),

//         ExamCountry7: ExamCountry7 ?? existingCourse.ExamCountry7,
//         ExamType7: ExamType7 ?? existingCourse.ExamType7,
//         ExamType7Subjects: stringifyIfArray(
//           ExamType7Subjects,
//           existingCourse.ExamType7Subjects
//         ),
//         ExamType7SubGrades: stringifyIfArray(
//           ExamType7SubGrades,
//           existingCourse.ExamType7SubGrades
//         ),

//         ExamCountry8: ExamCountry8 ?? existingCourse.ExamCountry8,
//         ExamType8: ExamType8 ?? existingCourse.ExamType8,
//         ExamType8Subjects: stringifyIfArray(
//           ExamType8Subjects,
//           existingCourse.ExamType8Subjects
//         ),
//         ExamType8SubGrades: stringifyIfArray(
//           ExamType8SubGrades,
//           existingCourse.ExamType8SubGrades
//         ),

//         ExamCountry9: ExamCountry9 ?? existingCourse.ExamCountry9,
//         ExamType9: ExamType9 ?? existingCourse.ExamType9,
//         ExamType9Subjects: stringifyIfArray(
//           ExamType9Subjects,
//           existingCourse.ExamType9Subjects
//         ),
//         ExamType9SubGrades: stringifyIfArray(
//           ExamType9SubGrades,
//           existingCourse.ExamType9SubGrades
//         ),

//         ExamCountry10: ExamCountry10 ?? existingCourse.ExamCountry10,
//         ExamType10: ExamType10 ?? existingCourse.ExamType10,
//         ExamType10Subjects: stringifyIfArray(
//           ExamType10Subjects,
//           existingCourse.ExamType10Subjects
//         ),
//         ExamType10SubGrades: stringifyIfArray(
//           ExamType10SubGrades,
//           existingCourse.ExamType10SubGrades
//         ),

//         Adminrule1: Adminrule1 ?? existingCourse.Adminrule1,
//         Adminrule2: Adminrule2 ?? existingCourse.Adminrule2,
//         Adminrule3: Adminrule3 ?? existingCourse.Adminrule3,
//         Adminrule4: Adminrule4 ?? existingCourse.Adminrule4,
//         Adminrule5: Adminrule5 ?? existingCourse.Adminrule5,
//       },
//     });

//     if (userId) {
//       const user = await db.user.findUnique({ where: { id: userId } });
//       if (user) {
//         await db.actionHistory.create({
//           data: {
//             action: 'Update',
//             entity: 'Course Admission Logic',
//             entityIds: [{ id: updatedCourse.id, title: updatedCourse.title }],
//             userId,
//           },
//         });
//       } else {
//         console.warn(
//           `Skipping ActionHistory creation: userId ${userId} does not exist`
//         );
//       }
//     }

//     return {
//       ok: true,
//       status: 200,
//       message: 'Course admission logic updated successfully',
//       data: updatedCourse,
//     };
//   } catch (error: any) {
//     console.error('Error updating course admission logic:', error);
//     return {
//       ok: false,
//       status: 500,
//       message: 'An error occurred while updating the course admission logic',
//       errors: [{ message: error.message }],
//     };
//   }
// };

export const updateCourseAdmissionService = async ({
  id,
  ExamCountry1,
  ExamType1,
  ExamType1Subjects,
  ExamType1SubGrades,
  ExamCountry2,
  ExamType2,
  ExamType2Subjects,
  ExamType2SubGrades,
  ExamCountry3,
  ExamType3,
  ExamType3Subjects,
  ExamType3SubGrades,
  ExamCountry4,
  ExamType4,
  ExamType4Subjects,
  ExamType4SubGrades,
  ExamCountry5,
  ExamType5,
  ExamType5Subjects,
  ExamType5SubGrades,
  ExamCountry6,
  ExamType6,
  ExamType6Subjects,
  ExamType6SubGrades,
  ExamCountry7,
  ExamType7,
  ExamType7Subjects,
  ExamType7SubGrades,
  ExamCountry8,
  ExamType8,
  ExamType8Subjects,
  ExamType8SubGrades,
  ExamCountry9,
  ExamType9,
  ExamType9Subjects,
  ExamType9SubGrades,
  ExamCountry10,
  ExamType10,
  ExamType10Subjects,
  ExamType10SubGrades,
  Adminrule1,
  Adminrule2,
  Adminrule3,
  Adminrule4,
  Adminrule5,
  jambCutOffMark,
  userId,
}: UpdateCourseAdmissionData & { userId: string; jambCutOffMark?: number }) => {
  try {
    const existingCourse = await db.course.findUnique({ where: { id } });
    if (!existingCourse) {
      return { ok: false, status: 404, message: 'Course not found' };
    }

    const stringifyIfArray = (value: any, fallback: any) => {
      return Array.isArray(value)
        ? JSON.stringify(value)
        : value !== undefined
          ? value
          : fallback;
    };

    // Validation function to check subjects and grades
    const validateSubjectsAndGrades = (
      subjects: any,
      grades: any,
      examNumber: number
    ) => {
      const hasSubjects = subjects !== undefined;
      const hasGrades = grades !== undefined;

      // If either is provided, both must be provided
      if (hasSubjects !== hasGrades) {
        throw new Error(
          `ExamType${examNumber}: Both subjects and grades must be provided together`
        );
      }

      // If both are provided, check their lengths match
      if (hasSubjects && hasGrades) {
        const subjectsArray = Array.isArray(subjects)
          ? subjects
          : JSON.parse(subjects || '[]');
        const gradesArray = Array.isArray(grades)
          ? grades
          : JSON.parse(grades || '[]');

        if (subjectsArray.length !== gradesArray.length) {
          throw new Error(
            `ExamType${examNumber}: Number of subjects (${subjectsArray.length}) does not match number of grades (${gradesArray.length})`
          );
        }
      }
    };

    // Validate all exam types
    validateSubjectsAndGrades(ExamType1Subjects, ExamType1SubGrades, 1);
    validateSubjectsAndGrades(ExamType2Subjects, ExamType2SubGrades, 2);
    validateSubjectsAndGrades(ExamType3Subjects, ExamType3SubGrades, 3);
    validateSubjectsAndGrades(ExamType4Subjects, ExamType4SubGrades, 4);
    validateSubjectsAndGrades(ExamType5Subjects, ExamType5SubGrades, 5);
    validateSubjectsAndGrades(ExamType6Subjects, ExamType6SubGrades, 6);
    validateSubjectsAndGrades(ExamType7Subjects, ExamType7SubGrades, 7);
    validateSubjectsAndGrades(ExamType8Subjects, ExamType8SubGrades, 8);
    validateSubjectsAndGrades(ExamType9Subjects, ExamType9SubGrades, 9);
    validateSubjectsAndGrades(ExamType10Subjects, ExamType10SubGrades, 10);

    const updatedCourse = await db.course.update({
      where: { id },
      data: {
        ExamCountry1: ExamCountry1 ?? existingCourse.ExamCountry1,
        ExamType1: ExamType1 ?? existingCourse.ExamType1,
        ExamType1Subjects: stringifyIfArray(
          ExamType1Subjects,
          existingCourse.ExamType1Subjects
        ),
        ExamType1SubGrades: stringifyIfArray(
          ExamType1SubGrades,
          existingCourse.ExamType1SubGrades
        ),

        ExamCountry2: ExamCountry2 ?? existingCourse.ExamCountry2,
        ExamType2: ExamType2 ?? existingCourse.ExamType2,
        ExamType2Subjects: stringifyIfArray(
          ExamType2Subjects,
          existingCourse.ExamType2Subjects
        ),
        ExamType2SubGrades: stringifyIfArray(
          ExamType2SubGrades,
          existingCourse.ExamType2SubGrades
        ),

        ExamCountry3: ExamCountry3 ?? existingCourse.ExamCountry3,
        ExamType3: ExamType3 ?? existingCourse.ExamType3,
        ExamType3Subjects: stringifyIfArray(
          ExamType3Subjects,
          existingCourse.ExamType3Subjects
        ),
        ExamType3SubGrades: stringifyIfArray(
          ExamType3SubGrades,
          existingCourse.ExamType3SubGrades
        ),

        ExamCountry4: ExamCountry4 ?? existingCourse.ExamCountry4,
        ExamType4: ExamType4 ?? existingCourse.ExamType4,
        ExamType4Subjects: stringifyIfArray(
          ExamType4Subjects,
          existingCourse.ExamType4Subjects
        ),
        ExamType4SubGrades: stringifyIfArray(
          ExamType4SubGrades,
          existingCourse.ExamType4SubGrades
        ),

        ExamCountry5: ExamCountry5 ?? existingCourse.ExamCountry5,
        ExamType5: ExamType5 ?? existingCourse.ExamType5,
        ExamType5Subjects: stringifyIfArray(
          ExamType5Subjects,
          existingCourse.ExamType5Subjects
        ),
        ExamType5SubGrades: stringifyIfArray(
          ExamType5SubGrades,
          existingCourse.ExamType5SubGrades
        ),

        ExamCountry6: ExamCountry6 ?? existingCourse.ExamCountry6,
        ExamType6: ExamType6 ?? existingCourse.ExamType6,
        ExamType6Subjects: stringifyIfArray(
          ExamType6Subjects,
          existingCourse.ExamType6Subjects
        ),
        ExamType6SubGrades: stringifyIfArray(
          ExamType6SubGrades,
          existingCourse.ExamType6SubGrades
        ),

        ExamCountry7: ExamCountry7 ?? existingCourse.ExamCountry7,
        ExamType7: ExamType7 ?? existingCourse.ExamType7,
        ExamType7Subjects: stringifyIfArray(
          ExamType7Subjects,
          existingCourse.ExamType7Subjects
        ),
        ExamType7SubGrades: stringifyIfArray(
          ExamType7SubGrades,
          existingCourse.ExamType7SubGrades
        ),

        ExamCountry8: ExamCountry8 ?? existingCourse.ExamCountry8,
        ExamType8: ExamType8 ?? existingCourse.ExamType8,
        ExamType8Subjects: stringifyIfArray(
          ExamType8Subjects,
          existingCourse.ExamType8Subjects
        ),
        ExamType8SubGrades: stringifyIfArray(
          ExamType8SubGrades,
          existingCourse.ExamType8SubGrades
        ),

        ExamCountry9: ExamCountry9 ?? existingCourse.ExamCountry9,
        ExamType9: ExamType9 ?? existingCourse.ExamType9,
        ExamType9Subjects: stringifyIfArray(
          ExamType9Subjects,
          existingCourse.ExamType9Subjects
        ),
        ExamType9SubGrades: stringifyIfArray(
          ExamType9SubGrades,
          existingCourse.ExamType9SubGrades
        ),

        ExamCountry10: ExamCountry10 ?? existingCourse.ExamCountry10,
        ExamType10: ExamType10 ?? existingCourse.ExamType10,
        ExamType10Subjects: stringifyIfArray(
          ExamType10Subjects,
          existingCourse.ExamType10Subjects
        ),
        ExamType10SubGrades: stringifyIfArray(
          ExamType10SubGrades,
          existingCourse.ExamType10SubGrades
        ),

        Adminrule1: Adminrule1 ?? existingCourse.Adminrule1,
        Adminrule2: Adminrule2 ?? existingCourse.Adminrule2,
        Adminrule3: Adminrule3 ?? existingCourse.Adminrule3,
        Adminrule4: Adminrule4 ?? existingCourse.Adminrule4,
        Adminrule5: Adminrule5 ?? existingCourse.Adminrule5,
        jambCutOffMark: jambCutOffMark ?? existingCourse.jambCutOffMark,
      },
    });
    // Students who saved or were suggested this course hear that it changed (22 Dec 2026).
    await recordCourseChange(updatedCourse.id, changedFields(existingCourse as any, updatedCourse as any), 'admin', existingCourse as any);

    if (userId) {
      const user = await db.user.findUnique({ where: { id: userId } });
      if (user) {
        await db.actionHistory.create({
          data: {
            action: 'Update',
            entity: 'Course Admission Logic',
            entityIds: [{ id: updatedCourse.id, title: updatedCourse.title }],
            userId,
          },
        });
      } else {
        console.warn(
          `Skipping ActionHistory creation: userId ${userId} does not exist`
        );
      }
    }

    return {
      ok: true,
      status: 200,
      message: 'Course admission logic updated successfully',
      data: updatedCourse,
    };
  } catch (error: any) {
    console.error('Error updating course admission logic:', error);
    return {
      ok: false,
      status: 500,
      message: 'An error occurred while updating the course admission logic',
      errors: [{ message: error.message }],
    };
  }
};

// export const updateBulkCourseAdmissionsService = async (
//   admissions: UpdateCourseAdmissionData[],
//   userId: string,
//   fileName: string
// ) => {
//   const BATCH_SIZE = 50;
//   const successfulUpdates: { id: string; title: string }[] = [];
//   const failedUpdates: any[] = [];
//   const skippedUpdates: any[] = [];

//   for (let i = 0; i < admissions.length; i += BATCH_SIZE) {
//     const batch = admissions.slice(i, i + BATCH_SIZE);

//     try {
//       // Use a SINGLE transaction for the entire batch
//       const result = await db.$transaction(
//         async (tx) => {
//           const batchSuccess: { id: string; title: string }[] = [];
//           const batchFailures: any[] = [];
//           const batchSkipped: any[] = [];

//           for (const admission of batch) {
//             let existingCourse: any = null;
//             try {
//               if (!admission.id) {
//                 throw new Error('Missing course ID');
//               }

//               existingCourse = await tx.course.findUnique({
//                 where: { id: admission.id },
//               });

//               if (!existingCourse) {
//                 throw new Error(`Course with ID ${admission.id} not found`);
//               }

//               const stringifyIfArray = (value: any, fallback: any) => {
//                 return Array.isArray(value)
//                   ? JSON.stringify(value)
//                   : value !== undefined
//                     ? value
//                     : fallback;
//               };

//               // Validate subjects and grades for each exam type (removed grade range validation)
//               const validateSubjectsAndGrades = (
//                 subjects: any,
//                 grades: any,
//                 examNumber: number
//               ) => {
//                 const hasSubjects = subjects !== undefined;
//                 const hasGrades = grades !== undefined;

//                 if (hasSubjects !== hasGrades) {
//                   throw new Error(
//                     `ExamType${examNumber}: Both subjects and grades must be provided together`
//                   );
//                 }

//                 if (hasSubjects && hasGrades) {
//                   const subjectsArray = Array.isArray(subjects)
//                     ? subjects
//                     : JSON.parse(subjects || '[]');
//                   const gradesArray = Array.isArray(grades)
//                     ? grades
//                     : JSON.parse(grades || '[]');

//                   if (subjectsArray.length !== gradesArray.length) {
//                     throw new Error(
//                       `ExamType${examNumber}: Number of subjects (${subjectsArray.length}) does not match number of grades (${gradesArray.length})`
//                     );
//                   }
//                   // Removed grade range validation (0-100 check)
//                 }
//               };

//               // Validate all exam types
//               let hasChanges = false;
//               const updateData: any = {};

//               for (let i = 1; i <= 10; i++) {
//                 const examCountry = (admission as any)[`ExamCountry${i}`];
//                 const examType = (admission as any)[`ExamType${i}`];
//                 const examSubjects = (admission as any)[`ExamType${i}Subjects`];
//                 const examGrades = (admission as any)[`ExamType${i}SubGrades`];

//                 // Check if any admission data is provided for this exam type
//                 if (
//                   examCountry !== undefined ||
//                   examType !== undefined ||
//                   examSubjects !== undefined ||
//                   examGrades !== undefined
//                 ) {
//                   validateSubjectsAndGrades(examSubjects, examGrades, i);
//                   hasChanges = true;
//                 }

//                 updateData[`ExamCountry${i}`] =
//                   examCountry ?? (existingCourse as any)[`ExamCountry${i}`];
//                 updateData[`ExamType${i}`] =
//                   examType ?? (existingCourse as any)[`ExamType${i}`];
//                 updateData[`ExamType${i}Subjects`] = stringifyIfArray(
//                   examSubjects,
//                   (existingCourse as any)[`ExamType${i}Subjects`]
//                 );
//                 updateData[`ExamType${i}SubGrades`] = stringifyIfArray(
//                   examGrades,
//                   (existingCourse as any)[`ExamType${i}SubGrades`]
//                 );
//               }

//               // Check admin rules for changes
//               const adminRules = [
//                 'Adminrule1',
//                 'Adminrule2',
//                 'Adminrule3',
//                 'Adminrule4',
//                 'Adminrule5',
//               ];
//               adminRules.forEach((rule) => {
//                 if ((admission as any)[rule] !== undefined) {
//                   hasChanges = true;
//                   updateData[rule] =
//                     (admission as any)[rule] ?? (existingCourse as any)[rule];
//                 }
//               });

//               // Check if there are actual changes
//               if (!hasChanges) {
//                 batchSkipped.push({
//                   id: admission.id,
//                   title: existingCourse.title,
//                   message: `No admission logic changes for course with ID ${admission.id}`,
//                 });
//                 continue;
//               }

//               const updatedCourse = await tx.course.update({
//                 where: { id: admission.id },
//                 data: updateData,
//               });

//               batchSuccess.push({
//                 id: updatedCourse.id,
//                 title: updatedCourse.title,
//               });
//             } catch (error: any) {
//               const userFriendlyMessage = getFriendlyAdmissionErrorMessage(
//                 error,
//                 admission.id,
//                 existingCourse?.title
//               );
//               batchFailures.push({
//                 admission,
//                 error: userFriendlyMessage,
//               });
//             }
//           }

//           return { batchSuccess, batchFailures, batchSkipped };
//         },
//         {
//           timeout: 120000, // Increased to 120 seconds for larger batches or slow operations
//           maxWait: 120000,
//         }
//       );

//       successfulUpdates.push(...result.batchSuccess);
//       failedUpdates.push(...result.batchFailures);
//       skippedUpdates.push(...result.batchSkipped);
//     } catch (batchError) {
//       // If the entire transaction fails, mark all admissions in batch as failed
//       for (const admission of batch) {
//         failedUpdates.push({
//           admission,
//           error:
//             'Batch processing failed - transaction timeout or database error',
//         });
//       }
//     }

//     // Small delay between batches
//     if (i + BATCH_SIZE < admissions.length) {
//       await new Promise((resolve) => setTimeout(resolve, 100));
//     }
//   }

//   // Batch create failure logs
//   if (failedUpdates.length > 0) {
//     await db.bulkOperationFailure.createMany({
//       data: failedUpdates.map((failure) => ({
//         entity: 'Course Admission',
//         operation: 'Update',
//         itemData: failure.admission as any,
//         errorMessage: failure.error,
//       })),
//       skipDuplicates: false, // Removed skipDuplicates to log all failures
//     });
//   }

//   // Log action history
//   if (
//     successfulUpdates.length > 0 ||
//     failedUpdates.length > 0 ||
//     skippedUpdates.length > 0
//   ) {
//     const userExists = userId
//       ? !!(await db.user.findUnique({ where: { id: userId } }))
//       : false;

//     if (userExists) {
//       await db.actionHistory.create({
//         data: {
//           action: 'Bulk Update',
//           entity: 'Course Admission Logic',
//           entityIds: successfulUpdates.map(({ id, title }) => ({
//             id,
//             name: title,
//           })),
//           userId: userId,
//           metadata: {
//             successCount: successfulUpdates.length,
//             failedCount: failedUpdates.length,
//             skippedCount: skippedUpdates.length,
//             fileName: fileName,
//             failedMessages: failedUpdates.map((f) => f.error),
//             failedItems: failedUpdates,
//             skippedItems: skippedUpdates,
//           },
//         },
//       });
//     } else {
//       console.warn(
//         `Skipping ActionHistory creation: userId ${userId} does not exist`
//       );
//     }
//   }

//   return {
//     message: 'Bulk admission logic update process completed',
//     data: {
//       updated: successfulUpdates,
//       failed: failedUpdates,
//       skipped: skippedUpdates,
//     },
//   };
// };

// Admission-specific error message helper

// Assuming withTimeout is defined at the file level:
const withTimeout = <T>(
  promise: Promise<T>,
  timeoutMs: number,
  errorMessage: string
): Promise<T> => {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) =>
      setTimeout(() => reject(new Error(errorMessage)), timeoutMs)
    ),
  ]);
};

export const updateBulkCourseAdmissionsService = async (
  admissions: UpdateCourseAdmissionData[],
  userId: string,
  fileName: string
) => {
  const BATCH_SIZE = 50;
  const successfulUpdates: { id: string; title: string }[] = [];
  const failedUpdates: any[] = [];
  const skippedUpdates: any[] = [];

  for (let i = 0; i < admissions.length; i += BATCH_SIZE) {
    const batch = admissions.slice(i, i + BATCH_SIZE);

    try {
      const results = await Promise.allSettled(
        batch.map(async (admission) => {
          let existingCourse: any = null;
          try {
            if (!admission.id) throw new Error('Missing course ID');
            existingCourse = await withTimeout(
              db.course.findUnique({ where: { id: admission.id } }),
              120000,
              `Timeout finding course with ID "${admission.id}"`
            );
            if (!existingCourse)
              throw new Error(`Course with ID ${admission.id} not found`);

            const stringifyIfArray = (value: any, fallback: any) => {
              return Array.isArray(value)
                ? JSON.stringify(value)
                : value !== undefined
                  ? value
                  : fallback;
            };

            const validateSubjectsAndGrades = (
              subjects: any,
              grades: any,
              examNumber: number
            ) => {
              const hasSubjects = subjects !== undefined;
              const hasGrades = grades !== undefined;

              if (hasSubjects !== hasGrades) {
                throw new Error(
                  `ExamType${examNumber}: Both subjects and grades must be provided together`
                );
              }

              if (hasSubjects && hasGrades) {
                const subjectsArray = Array.isArray(subjects)
                  ? subjects
                  : JSON.parse(subjects || '[]');
                const gradesArray = Array.isArray(grades)
                  ? grades
                  : JSON.parse(grades || '[]');

                if (subjectsArray.length !== gradesArray.length) {
                  throw new Error(
                    `ExamType${examNumber}: Number of subjects (${subjectsArray.length}) does not match number of grades (${gradesArray.length})`
                  );
                }
              }
            };

            let hasChanges = false;
            const updateData: any = {};

            for (let i = 1; i <= 10; i++) {
              const examCountry = (admission as any)[`ExamCountry${i}`];
              const examType = (admission as any)[`ExamType${i}`];
              const examSubjects = (admission as any)[`ExamType${i}Subjects`];
              const examGrades = (admission as any)[`ExamType${i}SubGrades`];

              if (
                examCountry !== undefined ||
                examType !== undefined ||
                examSubjects !== undefined ||
                examGrades !== undefined
              ) {
                validateSubjectsAndGrades(examSubjects, examGrades, i);
                hasChanges = true;
              }

              updateData[`ExamCountry${i}`] =
                examCountry ?? (existingCourse as any)[`ExamCountry${i}`];
              updateData[`ExamType${i}`] =
                examType ?? (existingCourse as any)[`ExamType${i}`];
              updateData[`ExamType${i}Subjects`] = stringifyIfArray(
                examSubjects,
                (existingCourse as any)[`ExamType${i}Subjects`]
              );
              updateData[`ExamType${i}SubGrades`] = stringifyIfArray(
                examGrades,
                (existingCourse as any)[`ExamType${i}SubGrades`]
              );
            }

            const adminRules = [
              'Adminrule1',
              'Adminrule2',
              'Adminrule3',
              'Adminrule4',
              'Adminrule5',
            ];
            adminRules.forEach((rule) => {
              if ((admission as any)[rule] !== undefined) {
                hasChanges = true;
                updateData[rule] =
                  (admission as any)[rule] ?? (existingCourse as any)[rule];
              }
            });

            if (admission.jambCutOffMark !== undefined) {
              hasChanges = true;
              updateData.jambCutOffMark =
                admission.jambCutOffMark ?? existingCourse.jambCutOffMark;
            }

            if (!hasChanges) {
              return {
                id: admission.id,
                title: existingCourse.title,
                message: `No admission logic changes for course with ID ${admission.id}`,
              };
            }

            const updatedCourse = await withTimeout(
              db.course.update({
                where: { id: admission.id },
                data: updateData,
              }),
              120000,
              `Timeout updating course with ID "${admission.id}"`
            );
            await recordCourseChange(updatedCourse.id, changedFields(existingCourse as any, { ...existingCourse, ...updateData } as any), 'admin', existingCourse as any);
            return { id: updatedCourse.id, title: updatedCourse.title };
          } catch (error: any) {
            return {
              admission,
              error: getFriendlyAdmissionErrorMessage(
                error,
                admission.id,
                existingCourse?.title
              ),
            };
          }
        })
      );

      const batchSuccessful = results
        .filter(
          (
            result
          ): result is PromiseFulfilledResult<{ id: string; title: string }> =>
            result.status === 'fulfilled' && !('message' in result.value) && !('error' in result.value) // a failed row is not a success
        )
        .map((result) => result.value);
      const batchSkipped = results
        .filter(
          (
            result
          ): result is PromiseFulfilledResult<{
            id: string;
            title: string;
            message: string;
          }> => result.status === 'fulfilled' && 'message' in result.value
        )
        .map((result) => ({
          id: result.value.id,
          title: result.value.title,
          message: result.value.message,
        }));
      const batchFailed = results
        .filter(
          (
            result
          ): result is
            | PromiseRejectedResult
            | PromiseFulfilledResult<{ admission: any; error: string }> =>
            result.status === 'rejected' || 'error' in result.value
        )
        .map((result) =>
          result.status === 'fulfilled'
            ? result.value
            : {
                admission: batch[results.indexOf(result)],
                error: result.reason.message,
              }
        );

      successfulUpdates.push(...batchSuccessful);
      failedUpdates.push(...batchFailed);
      skippedUpdates.push(...batchSkipped);
    } catch (batchError) {
      // Handle unexpected batch-level errors (e.g., database disconnection)
      for (const admission of batch) {
        failedUpdates.push({
          admission,
          error: 'Batch processing failed due to an unexpected error',
        });
      }
    }

    // Small delay between batches
    if (i + BATCH_SIZE < admissions.length) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }

  // Batch create failure logs
  if (failedUpdates.length > 0) {
    await db.bulkOperationFailure.createMany({
      data: failedUpdates.map((failure) => ({
        entity: 'Course Admission',
        operation: 'Update',
        itemData: failure.admission as any,
        errorMessage: failure.error,
      })),
      skipDuplicates: false, // Removed skipDuplicates to log all failures
    });
  }

  // Log action history
  if (
    successfulUpdates.length > 0 ||
    failedUpdates.length > 0 ||
    skippedUpdates.length > 0
  ) {
    const userExists = userId
      ? !!(await db.user.findUnique({ where: { id: userId } }))
      : false;

    if (userExists) {
      await db.actionHistory.create({
        data: {
          action: 'Bulk Update',
          entity: 'Course Admission Logic',
          entityIds: successfulUpdates.map(({ id, title }) => ({
            id,
            name: title,
          })),
          userId: userId,
          metadata: {
            successCount: successfulUpdates.length,
            failedCount: failedUpdates.length,
            skippedCount: skippedUpdates.length,
            fileName: fileName,
            failedMessages: failedUpdates.map((f) => f.error),
            failedItems: failedUpdates,
            skippedItems: skippedUpdates,
          },
        },
      });
    } else {
      console.warn(
        `Skipping ActionHistory creation: userId ${userId} does not exist`
      );
    }
  }

  return {
    message: 'Bulk admission logic update process completed',
    data: {
      updated: successfulUpdates,
      failed: failedUpdates,
      skipped: skippedUpdates,
    },
  };
};

const getFriendlyAdmissionErrorMessage = (
  error: any,
  courseId: string,
  courseTitle?: string
): string => {
  const courseName = courseTitle || `ID ${courseId}`;

  if (error.message.includes('Missing course ID')) {
    return 'Course ID is required to update admission logic';
  }

  if (error.message.includes('Course with ID')) {
    const idMatch = error.message.match(/ID ([^ ]+)/);
    const id = idMatch ? idMatch[1] : courseId;
    return `Course with ID "${id}" not found. Cannot update admission logic.`;
  }

  if (
    error.message.includes('ExamType') &&
    error.message.includes('subjects and grades')
  ) {
    return `For ${courseName}: ${error.message}. Please provide both subjects and grades together.`;
  }

  if (error.message.includes('does not match number of grades')) {
    return `For ${courseName}: ${error.message}. Each subject must have a corresponding grade.`;
  }

  if (error.message.includes('Invalid grade')) {
    return `For ${courseName}: ${error.message}. Grades must be numeric values between 0 and 100.`;
  }

  if (error.message.includes('JSON')) {
    return `For ${courseName}: Invalid format for subjects or grades. Please provide valid JSON arrays.`;
  }

  if (error.code === 'P2002') {
    return `Admission logic update failed for ${courseName}. Duplicate entry detected.`;
  }

  if (error.code === 'P2003') {
    return `Invalid reference data for ${courseName}. Please check exam types and countries.`;
  }

  if (error.message.includes('Batch processing failed')) {
    return `Admission logic update for ${courseName} failed due to system timeout. Please try again.`;
  }

  // Default error message with course context
  return `Failed to update admission logic for ${courseName}: ${error.message}`;
};

// users' Academic History
export const createAcademicRecordService = async (data: AcademicRecordData) => {
  try {
    // Preprocess data to handle arrays by converting them to JSON strings
    const processedData = {
      userId: data.userId,
      ExamCountry1: data.ExamCountry1,
      ExamType1: data.ExamType1,
      ExamType1Subjects: Array.isArray(data.ExamType1Subjects)
        ? JSON.stringify(data.ExamType1Subjects)
        : data.ExamType1Subjects,
      ExamType1SubGrades: Array.isArray(data.ExamType1SubGrades)
        ? JSON.stringify(data.ExamType1SubGrades)
        : data.ExamType1SubGrades,
      ExamCountry2: data.ExamCountry2,
      ExamType2: data.ExamType2,
      ExamType2Subjects: Array.isArray(data.ExamType2Subjects)
        ? JSON.stringify(data.ExamType2Subjects)
        : data.ExamType2Subjects,
      ExamType2SubGrades: Array.isArray(data.ExamType2SubGrades)
        ? JSON.stringify(data.ExamType2SubGrades)
        : data.ExamType2SubGrades,
      ExamCountry3: data.ExamCountry3,
      ExamType3: data.ExamType3,
      ExamType3Subjects: Array.isArray(data.ExamType3Subjects)
        ? JSON.stringify(data.ExamType3Subjects)
        : data.ExamType3Subjects,
      ExamType3SubGrades: Array.isArray(data.ExamType3SubGrades)
        ? JSON.stringify(data.ExamType3SubGrades)
        : data.ExamType3SubGrades,
      ExamCountry4: data.ExamCountry4,
      ExamType4: data.ExamType4,
      ExamType4Subjects: Array.isArray(data.ExamType4Subjects)
        ? JSON.stringify(data.ExamType4Subjects)
        : data.ExamType4Subjects,
      ExamType4SubGrades: Array.isArray(data.ExamType4SubGrades)
        ? JSON.stringify(data.ExamType4SubGrades)
        : data.ExamType4SubGrades,
      ExamCountry5: data.ExamCountry5,
      ExamType5: data.ExamType5,
      ExamType5Subjects: Array.isArray(data.ExamType5Subjects)
        ? JSON.stringify(data.ExamType5Subjects)
        : data.ExamType5Subjects,
      ExamType5SubGrades: Array.isArray(data.ExamType5SubGrades)
        ? JSON.stringify(data.ExamType5SubGrades)
        : data.ExamType5SubGrades,
      ExamCountry6: data.ExamCountry6,
      ExamType6: data.ExamType6,
      ExamType6Subjects: Array.isArray(data.ExamType6Subjects)
        ? JSON.stringify(data.ExamType6Subjects)
        : data.ExamType6Subjects,
      ExamType6SubGrades: Array.isArray(data.ExamType6SubGrades)
        ? JSON.stringify(data.ExamType6SubGrades)
        : data.ExamType6SubGrades,
      ExamCountry7: data.ExamCountry7,
      ExamType7: data.ExamType7,
      ExamType7Subjects: Array.isArray(data.ExamType7Subjects)
        ? JSON.stringify(data.ExamType7Subjects)
        : data.ExamType7Subjects,
      ExamType7SubGrades: Array.isArray(data.ExamType7SubGrades)
        ? JSON.stringify(data.ExamType7SubGrades)
        : data.ExamType7SubGrades,
      ExamCountry8: data.ExamCountry8,
      ExamType8: data.ExamType8,
      ExamType8Subjects: Array.isArray(data.ExamType8Subjects)
        ? JSON.stringify(data.ExamType8Subjects)
        : data.ExamType8Subjects,
      ExamType8SubGrades: Array.isArray(data.ExamType8SubGrades)
        ? JSON.stringify(data.ExamType8SubGrades)
        : data.ExamType8SubGrades,
      ExamCountry9: data.ExamCountry9,
      ExamType9: data.ExamType9,
      ExamType9Subjects: Array.isArray(data.ExamType9Subjects)
        ? JSON.stringify(data.ExamType9Subjects)
        : data.ExamType9Subjects,
      ExamType9SubGrades: Array.isArray(data.ExamType9SubGrades)
        ? JSON.stringify(data.ExamType9SubGrades)
        : data.ExamType9SubGrades,
      ExamCountry10: data.ExamCountry10,
      ExamType10: data.ExamType10,
      ExamType10Subjects: Array.isArray(data.ExamType10Subjects)
        ? JSON.stringify(data.ExamType10Subjects)
        : data.ExamType10Subjects,
      ExamType10SubGrades: Array.isArray(data.ExamType10SubGrades)
        ? JSON.stringify(data.ExamType10SubGrades)
        : data.ExamType10SubGrades,
    };

    // One record per student: if the student already has one, these exams are saved into
    // it (same exam type replaced, other exams kept) instead of creating a second record.
    const academicRecord = await saveExamsMerged(processedData.userId, examsOf(processedData));
    return {
      ok: true,
      status: 201,
      message: 'Academic record created successfully',
      data: academicRecord,
    };
  } catch (error: any) {
    console.error('Error creating academic record:', error);
    return {
      ok: false,
      status: 500,
      message: 'An error occurred while creating the academic record',
      errors: [{ message: error.message }],
    };
  }
};

export const updateAcademicRecordService = async (data: AcademicRecordData) => {
  try {
    const { id: askedId, userId, ...updateData } = data;
    // A page opened before duplicates were merged may still hold a removed record's id:
    // fall back to the student's one record so their edit still saves.
    const existingRecord =
      (await db.academicRecord.findUnique({ where: { id: askedId } })) ?? (await myRecord(userId));
    const id = existingRecord?.id ?? askedId;
    if (!existingRecord) {
      return {
        ok: false,
        status: 404,
        message: 'Academic record not found',
      };
    }
    if (existingRecord.userId !== userId) {
      return {
        ok: false,
        status: 403,
        message: 'Unauthorized: Record does not belong to user',
      };
    }

    const stringifyIfArray = (value: any, fallback: any) => {
      return Array.isArray(value)
        ? JSON.stringify(value)
        : value !== undefined
          ? value
          : fallback;
    };

    const validatedData = {
      ExamCountry1: updateData.ExamCountry1 ?? existingRecord.ExamCountry1,
      ExamType1: updateData.ExamType1 ?? existingRecord.ExamType1,
      ExamType1Subjects: stringifyIfArray(
        updateData.ExamType1Subjects,
        existingRecord.ExamType1Subjects
      ),
      ExamType1SubGrades: stringifyIfArray(
        updateData.ExamType1SubGrades,
        existingRecord.ExamType1SubGrades
      ),
      ExamCountry2: updateData.ExamCountry2 ?? existingRecord.ExamCountry2,
      ExamType2: updateData.ExamType2 ?? existingRecord.ExamType2,
      ExamType2Subjects: stringifyIfArray(
        updateData.ExamType2Subjects,
        existingRecord.ExamType2Subjects
      ),
      ExamType2SubGrades: stringifyIfArray(
        updateData.ExamType2SubGrades,
        existingRecord.ExamType2SubGrades
      ),
      ExamCountry3: updateData.ExamCountry3 ?? existingRecord.ExamCountry3,
      ExamType3: updateData.ExamType3 ?? existingRecord.ExamType3,
      ExamType3Subjects: stringifyIfArray(
        updateData.ExamType3Subjects,
        existingRecord.ExamType3Subjects
      ),
      ExamType3SubGrades: stringifyIfArray(
        updateData.ExamType3SubGrades,
        existingRecord.ExamType3SubGrades
      ),
      ExamCountry4: updateData.ExamCountry4 ?? existingRecord.ExamCountry4,
      ExamType4: updateData.ExamType4 ?? existingRecord.ExamType4,
      ExamType4Subjects: stringifyIfArray(
        updateData.ExamType4Subjects,
        existingRecord.ExamType4Subjects
      ),
      ExamType4SubGrades: stringifyIfArray(
        updateData.ExamType4SubGrades,
        existingRecord.ExamType4SubGrades
      ),
      ExamCountry5: updateData.ExamCountry5 ?? existingRecord.ExamCountry5,
      ExamType5: updateData.ExamType5 ?? existingRecord.ExamType5,
      ExamType5Subjects: stringifyIfArray(
        updateData.ExamType5Subjects,
        existingRecord.ExamType5Subjects
      ),
      ExamType5SubGrades: stringifyIfArray(
        updateData.ExamType5SubGrades,
        existingRecord.ExamType5SubGrades
      ),
      ExamCountry6: updateData.ExamCountry6 ?? existingRecord.ExamCountry6,
      ExamType6: updateData.ExamType6 ?? existingRecord.ExamType6,
      ExamType6Subjects: stringifyIfArray(
        updateData.ExamType6Subjects,
        existingRecord.ExamType6Subjects
      ),
      ExamType6SubGrades: stringifyIfArray(
        updateData.ExamType6SubGrades,
        existingRecord.ExamType6SubGrades
      ),
      ExamCountry7: updateData.ExamCountry7 ?? existingRecord.ExamCountry7,
      ExamType7: updateData.ExamType7 ?? existingRecord.ExamType7,
      ExamType7Subjects: stringifyIfArray(
        updateData.ExamType7Subjects,
        existingRecord.ExamType7Subjects
      ),
      ExamType7SubGrades: stringifyIfArray(
        updateData.ExamType7SubGrades,
        existingRecord.ExamType7SubGrades
      ),
      ExamCountry8: updateData.ExamCountry8 ?? existingRecord.ExamCountry8,
      ExamType8: updateData.ExamType8 ?? existingRecord.ExamType8,
      ExamType8Subjects: stringifyIfArray(
        updateData.ExamType8Subjects,
        existingRecord.ExamType8Subjects
      ),
      ExamType8SubGrades: stringifyIfArray(
        updateData.ExamType8SubGrades,
        existingRecord.ExamType8SubGrades
      ),
      ExamCountry9: updateData.ExamCountry9 ?? existingRecord.ExamCountry9,
      ExamType9: updateData.ExamType9 ?? existingRecord.ExamType9,
      ExamType9Subjects: stringifyIfArray(
        updateData.ExamType9Subjects,
        existingRecord.ExamType9Subjects
      ),
      ExamType9SubGrades: stringifyIfArray(
        updateData.ExamType9SubGrades,
        existingRecord.ExamType9SubGrades
      ),
      ExamCountry10: updateData.ExamCountry10 ?? existingRecord.ExamCountry10,
      ExamType10: updateData.ExamType10 ?? existingRecord.ExamType10,
      ExamType10Subjects: stringifyIfArray(
        updateData.ExamType10Subjects,
        existingRecord.ExamType10Subjects
      ),
      ExamType10SubGrades: stringifyIfArray(
        updateData.ExamType10SubGrades,
        existingRecord.ExamType10SubGrades
      ),
    };

    const updatedRecord = await db.academicRecord.update({
      where: { id },
      data: validatedData,
    });

    return {
      ok: true,
      status: 200,
      message: 'Academic record updated successfully',
      data: updatedRecord,
    };
  } catch (error: any) {
    console.error('Error updating academic record:', error);
    return {
      ok: false,
      status: 500,
      message: 'An error occurred while updating the academic record',
      errors: [{ message: error.message }],
    };
  }
};

export const deleteAcademicRecordService = async ({
  id,
  userId,
}: {
  id: string;
  userId: string;
}) => {
  try {
    const existingRecord = await db.academicRecord.findUnique({
      where: { id },
    });
    if (!existingRecord) {
      return {
        ok: false,
        status: 404,
        message: 'Academic record not found',
      };
    }
    if (existingRecord.userId !== userId) {
      return {
        ok: false,
        status: 403,
        message: 'Unauthorized: Record does not belong to user',
      };
    }

    const deletedRecord = await db.academicRecord.delete({
      where: { id },
    });

    return {
      ok: true,
      status: 200,
      message: 'Academic record deleted successfully',
      data: deletedRecord, // Optionally return the deleted record
    };
  } catch (error: any) {
    console.error('Error deleting academic record:', error);
    return {
      ok: false,
      status: 500,
      message: 'An error occurred while deleting the academic record',
      errors: [{ message: error.message }],
    };
  }
};

export const getAcademicRecordService = async ({
  userId,
}: {
  userId: string;
}) => {
  try {
    // The student's one record (any duplicates are merged first), as a list of one so the
    // reply keeps its old shape.
    const one = await myRecord(userId);
    const academicRecords = one ? [one] : [];

    if (academicRecords.length === 0) {
      return {
        ok: false,
        status: 404,
        message: 'No academic records found for this user',
      };
    }

    // Parse JSON strings into arrays for each record
    const parsedRecords = academicRecords.map((record) => ({
      ...record,
      ExamType1Subjects: record.ExamType1Subjects
        ? JSON.parse(record.ExamType1Subjects)
        : null,
      ExamType1SubGrades: record.ExamType1SubGrades
        ? JSON.parse(record.ExamType1SubGrades)
        : null,
      ExamType2Subjects: record.ExamType2Subjects
        ? JSON.parse(record.ExamType2Subjects)
        : null,
      ExamType2SubGrades: record.ExamType2SubGrades
        ? JSON.parse(record.ExamType2SubGrades)
        : null,
      ExamType3Subjects: record.ExamType3Subjects
        ? JSON.parse(record.ExamType3Subjects)
        : null,
      ExamType3SubGrades: record.ExamType3SubGrades
        ? JSON.parse(record.ExamType3SubGrades)
        : null,
      ExamType4Subjects: record.ExamType4Subjects
        ? JSON.parse(record.ExamType4Subjects)
        : null,
      ExamType4SubGrades: record.ExamType4SubGrades
        ? JSON.parse(record.ExamType4SubGrades)
        : null,
      ExamType5Subjects: record.ExamType5Subjects
        ? JSON.parse(record.ExamType5Subjects)
        : null,
      ExamType5SubGrades: record.ExamType5SubGrades
        ? JSON.parse(record.ExamType5SubGrades)
        : null,
      ExamType6Subjects: record.ExamType6Subjects
        ? JSON.parse(record.ExamType6Subjects)
        : null,
      ExamType6SubGrades: record.ExamType6SubGrades
        ? JSON.parse(record.ExamType6SubGrades)
        : null,
      ExamType7Subjects: record.ExamType7Subjects
        ? JSON.parse(record.ExamType7Subjects)
        : null,
      ExamType7SubGrades: record.ExamType7SubGrades
        ? JSON.parse(record.ExamType7SubGrades)
        : null,
      ExamType8Subjects: record.ExamType8Subjects
        ? JSON.parse(record.ExamType8Subjects)
        : null,
      ExamType8SubGrades: record.ExamType8SubGrades
        ? JSON.parse(record.ExamType8SubGrades)
        : null,
      ExamType9Subjects: record.ExamType9Subjects
        ? JSON.parse(record.ExamType9Subjects)
        : null,
      ExamType9SubGrades: record.ExamType9SubGrades
        ? JSON.parse(record.ExamType9SubGrades)
        : null,
      ExamType10Subjects: record.ExamType10Subjects
        ? JSON.parse(record.ExamType10Subjects)
        : null,
      ExamType10SubGrades: record.ExamType10SubGrades
        ? JSON.parse(record.ExamType10SubGrades)
        : null,
    }));

    return {
      ok: true,
      status: 200,
      message: 'Academic records retrieved successfully',
      data: parsedRecords,
    };
  } catch (error: any) {
    console.error('Error fetching academic records:', error);
    if (error.name === 'SyntaxError') {
      return {
        ok: false,
        status: 500,
        message: 'Invalid JSON data in academic records',
        errors: [{ message: error.message }],
      };
    }
    return {
      ok: false,
      status: 500,
      message: 'An error occurred while fetching the academic records',
      errors: [{ message: error.message }],
    };
  }
};

// New service function for adding academic record by email
export const addUserRecordByEmailService = async (data: AcademicRecordData) => {
  try {
    // First find the user by email to get the userId
    const user = await db.user.findUnique({ where: { email: data.email } });
    if (!user) {
      return {
        ok: false,
        status: 404,
        message: 'User not found with the provided email',
        errors: [{ message: 'No user exists with the given email' }],
      };
    }

    // Preprocess data to handle arrays by converting them to JSON strings
    const processedData = {
      userId: user.id, // Set userId from the found user
      ExamCountry1: data.ExamCountry1,
      ExamType1: data.ExamType1,
      ExamType1Subjects: Array.isArray(data.ExamType1Subjects)
        ? JSON.stringify(data.ExamType1Subjects)
        : data.ExamType1Subjects,
      ExamType1SubGrades: Array.isArray(data.ExamType1SubGrades)
        ? JSON.stringify(data.ExamType1SubGrades)
        : data.ExamType1SubGrades,
      ExamCountry2: data.ExamCountry2,
      ExamType2: data.ExamType2,
      ExamType2Subjects: Array.isArray(data.ExamType2Subjects)
        ? JSON.stringify(data.ExamType2Subjects)
        : data.ExamType2Subjects,
      ExamType2SubGrades: Array.isArray(data.ExamType2SubGrades)
        ? JSON.stringify(data.ExamType2SubGrades)
        : data.ExamType2SubGrades,
      ExamCountry3: data.ExamCountry3,
      ExamType3: data.ExamType3,
      ExamType3Subjects: Array.isArray(data.ExamType3Subjects)
        ? JSON.stringify(data.ExamType3Subjects)
        : data.ExamType3Subjects,
      ExamType3SubGrades: Array.isArray(data.ExamType3SubGrades)
        ? JSON.stringify(data.ExamType3SubGrades)
        : data.ExamType3SubGrades,
      ExamCountry4: data.ExamCountry4,
      ExamType4: data.ExamType4,
      ExamType4Subjects: Array.isArray(data.ExamType4Subjects)
        ? JSON.stringify(data.ExamType4Subjects)
        : data.ExamType4Subjects,
      ExamType4SubGrades: Array.isArray(data.ExamType4SubGrades)
        ? JSON.stringify(data.ExamType4SubGrades)
        : data.ExamType4SubGrades,
      ExamCountry5: data.ExamCountry5,
      ExamType5: data.ExamType5,
      ExamType5Subjects: Array.isArray(data.ExamType5Subjects)
        ? JSON.stringify(data.ExamType5Subjects)
        : data.ExamType5Subjects,
      ExamType5SubGrades: Array.isArray(data.ExamType5SubGrades)
        ? JSON.stringify(data.ExamType5SubGrades)
        : data.ExamType5SubGrades,
      ExamCountry6: data.ExamCountry6,
      ExamType6: data.ExamType6,
      ExamType6Subjects: Array.isArray(data.ExamType6Subjects)
        ? JSON.stringify(data.ExamType6Subjects)
        : data.ExamType6Subjects,
      ExamType6SubGrades: Array.isArray(data.ExamType6SubGrades)
        ? JSON.stringify(data.ExamType6SubGrades)
        : data.ExamType6SubGrades,
      ExamCountry7: data.ExamCountry7,
      ExamType7: data.ExamType7,
      ExamType7Subjects: Array.isArray(data.ExamType7Subjects)
        ? JSON.stringify(data.ExamType7Subjects)
        : data.ExamType7Subjects,
      ExamType7SubGrades: Array.isArray(data.ExamType7SubGrades)
        ? JSON.stringify(data.ExamType7SubGrades)
        : data.ExamType7SubGrades,
      ExamCountry8: data.ExamCountry8,
      ExamType8: data.ExamType8,
      ExamType8Subjects: Array.isArray(data.ExamType8Subjects)
        ? JSON.stringify(data.ExamType8Subjects)
        : data.ExamType8Subjects,
      ExamType8SubGrades: Array.isArray(data.ExamType8SubGrades)
        ? JSON.stringify(data.ExamType8SubGrades)
        : data.ExamType8SubGrades,
      ExamCountry9: data.ExamCountry9,
      ExamType9: data.ExamType9,
      ExamType9Subjects: Array.isArray(data.ExamType9Subjects)
        ? JSON.stringify(data.ExamType9Subjects)
        : data.ExamType9Subjects,
      ExamType9SubGrades: Array.isArray(data.ExamType9SubGrades)
        ? JSON.stringify(data.ExamType9SubGrades)
        : data.ExamType9SubGrades,
      ExamCountry10: data.ExamCountry10,
      ExamType10: data.ExamType10,
      ExamType10Subjects: Array.isArray(data.ExamType10Subjects)
        ? JSON.stringify(data.ExamType10Subjects)
        : data.ExamType10Subjects,
      ExamType10SubGrades: Array.isArray(data.ExamType10SubGrades)
        ? JSON.stringify(data.ExamType10SubGrades)
        : data.ExamType10SubGrades,
    };

    // One record per student: if the student already has one, these exams are saved into
    // it (same exam type replaced, other exams kept) instead of creating a second record.
    const academicRecord = await saveExamsMerged(processedData.userId, examsOf(processedData));
    return {
      ok: true,
      status: 201,
      message: 'Academic record created successfully',
      data: academicRecord,
    };
  } catch (error: any) {
    console.error('Error creating academic record by email:', error);
    return {
      ok: false,
      status: 500,
      message: 'An error occurred while creating the academic record',
      errors: [{ message: error.message }],
    };
  }
};
