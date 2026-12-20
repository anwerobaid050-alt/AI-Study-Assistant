const assert = require("node:assert/strict");
const { once } = require("node:events");
const test = require("node:test");
const {
  MAX_UPLOAD_BYTES,
  StudyNotesError,
  extractStudyNotes,
} = require("../services/studyNotesService");

process.env.JWT_SECRET = "test-only-secret-that-is-long-enough-for-jwt-signing";

test("extracts TXT and Markdown study notes and validates text uploads", async () => {
  assert.equal(await extractStudyNotes({
    originalname: "lesson.txt",
    mimetype: "text/plain",
    buffer: Buffer.from("  Photosynthesis converts light into chemical energy.  "),
  }), "Photosynthesis converts light into chemical energy.");
  assert.equal(await extractStudyNotes({
    originalname: "lesson.md",
    mimetype: "text/markdown",
    buffer: Buffer.from("# Cell notes\r\nCells are the basic unit of life."),
  }), "# Cell notes\nCells are the basic unit of life.");

  await assert.rejects(
    extractStudyNotes({ originalname: "empty.txt", mimetype: "text/plain", buffer: Buffer.alloc(0) }),
    (error) => error instanceof StudyNotesError && error.code === "empty_file",
  );
  await assert.rejects(
    extractStudyNotes({ originalname: "notes.txt", mimetype: "text/plain", buffer: Buffer.from(" \n\t ") }),
    (error) => error instanceof StudyNotesError && error.code === "empty_text",
  );
  await assert.rejects(
    extractStudyNotes({
      originalname: "notes.txt",
      mimetype: "text/plain",
      buffer: Buffer.from([0x4e, 0x00, 0x6f, 0x74, 0x65]),
    }),
    (error) => error instanceof StudyNotesError && error.code === "invalid_text_file",
  );
  await assert.rejects(
    extractStudyNotes({
      originalname: "notes.txt",
      mimetype: "text/plain",
      buffer: Buffer.alloc(MAX_UPLOAD_BYTES + 1),
    }),
    (error) => error instanceof StudyNotesError && error.statusCode === 413,
  );
  await assert.rejects(
    extractStudyNotes({
      originalname: "notes.exe",
      mimetype: "application/octet-stream",
      buffer: Buffer.from("notes"),
    }),
    (error) => error instanceof StudyNotesError && error.code === "unsupported_file_type",
  );
});

test("accepts temporary in-memory study uploads through the backend route", async () => {
  const app = require("../server");
  const jwt = require("jsonwebtoken");
  const server = app.listen(0);
  await once(server, "listening");
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const authCookie = `study_assistant_token=${jwt.sign(
    { sub: "000000000000000000000001" },
    process.env.JWT_SECRET,
    { expiresIn: "1h" },
  )}`;

  try {
    const form = new FormData();
    form.append("file", new Blob(["Notes from a text file."], { type: "text/plain" }), "notes.txt");
    const response = await fetch(`${baseUrl}/api/study-notes/upload`, {
      method: "POST",
      headers: {
        Origin: "http://localhost:5173",
        Cookie: authCookie,
      },
      body: form,
    });

    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      fileName: "notes.txt",
      text: "Notes from a text file.",
    });

    const markdownForm = new FormData();
    markdownForm.append(
      "file",
      new Blob(["# Notes\nCells are the basic unit of life."], { type: "text/markdown" }),
      "lesson.md",
    );
    const markdownResponse = await fetch(`${baseUrl}/api/study-notes/upload`, {
      method: "POST",
      headers: {
        Origin: "http://localhost:5173",
        Cookie: authCookie,
      },
      body: markdownForm,
    });
    assert.equal(markdownResponse.status, 200);
    assert.deepEqual(await markdownResponse.json(), {
      fileName: "lesson.md",
      text: "# Notes\nCells are the basic unit of life.",
    });

    const oversizedForm = new FormData();
    oversizedForm.append(
      "file",
      new Blob([Buffer.alloc(MAX_UPLOAD_BYTES + 1)], { type: "text/plain" }),
      "large.txt",
    );
    const oversizedResponse = await fetch(`${baseUrl}/api/study-notes/upload`, {
      method: "POST",
      headers: {
        Origin: "http://localhost:5173",
        Cookie: authCookie,
      },
      body: oversizedForm,
    });
    assert.equal(oversizedResponse.status, 413);
  } finally {
    server.close();
    await once(server, "close");
  }
});
