const MAX_UPLOAD_BYTES = 2 * 1024 * 1024;
const MAX_EXTRACTED_TEXT_CHARS = 12000;

class StudyNotesError extends Error {
  constructor(message, statusCode, code) {
    super(message);
    this.name = "StudyNotesError";
    this.statusCode = statusCode;
    this.code = code;
  }
}

function validateFile(file) {
  if (!file || !Buffer.isBuffer(file.buffer)) {
    throw new StudyNotesError("Choose a study notes file to upload.", 400, "missing_file");
  }
  if (file.buffer.length === 0) {
    throw new StudyNotesError("The selected file is empty.", 400, "empty_file");
  }
  if (file.buffer.length > MAX_UPLOAD_BYTES) {
    throw new StudyNotesError("Files must be no larger than 2 MB.", 413, "file_too_large");
  }
  if (typeof file.originalname !== "string" || file.originalname.length > 255) {
    throw new StudyNotesError("The file name is invalid.", 400, "invalid_file_name");
  }

  const extension = file.originalname.split(".").pop()?.toLowerCase();
  if (!["txt", "md"].includes(extension)) {
    throw new StudyNotesError("Choose a .txt or .md file.", 400, "unsupported_file_type");
  }
  const mimeType = typeof file.mimetype === "string" ? file.mimetype.toLowerCase() : "";
  const allowedMimeTypes = ["", "application/octet-stream", "text/plain", "text/markdown", "text/x-markdown"];
  if (!allowedMimeTypes.includes(mimeType)) {
    throw new StudyNotesError("The file type does not match its extension.", 400, "invalid_file_type");
  }

  return extension;
}

async function extractStudyNotes(file) {
  validateFile(file);
  if (file.buffer.includes(0)) {
    throw new StudyNotesError("The selected text file is not readable.", 400, "invalid_text_file");
  }

  const text = file.buffer.toString("utf8");
  const cleanedText = text.replace(/\r\n?/g, "\n").trim();
  if (!cleanedText) {
    throw new StudyNotesError("The selected file contains no readable text.", 422, "empty_text");
  }
  if (cleanedText.length > MAX_EXTRACTED_TEXT_CHARS) {
    throw new StudyNotesError(
      `Extracted notes must be no longer than ${MAX_EXTRACTED_TEXT_CHARS} characters.`,
      413,
      "text_too_large",
    );
  }

  return cleanedText;
}

module.exports = {
  MAX_EXTRACTED_TEXT_CHARS,
  MAX_UPLOAD_BYTES,
  StudyNotesError,
  extractStudyNotes,
};
