const MAX_TITLE_WORDS = 8;
const MAX_TITLE_CHARS = 80;

function limitTitle(value) {
  if (value.length <= MAX_TITLE_CHARS) return value;
  return `${value.slice(0, MAX_TITLE_CHARS - 3).trimEnd()}...`;
}

function cleanTopic(value) {
  return value
    .replace(/\[[^\]]*\]/g, " ")
    .replace(/\s+(?:in simple (?:words|terms)|for beginners|step by step|briefly|in detail|with examples)\b[\s\S]*$/i, "")
    .replace(/\s+(?:and\s+)?(?:please\s+)?(?:include|add|provide)\s+(?:some\s+)?(?:examples|details)\b[\s\S]*$/i, "")
    .replace(/[?!.,;:]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function formatTopic(value, maxWords = MAX_TITLE_WORDS) {
  return cleanTopic(value).split(/\s+/).filter(Boolean).slice(0, maxWords).join(" ");
}

function sentenceCase(value) {
  return value ? `${value.charAt(0).toUpperCase()}${value.slice(1)}` : "";
}

function titleForHowQuestion(value) {
  const workMatch = value.match(
    /^how\s+(?:(?:does|do)\s+)?(.+?)\s+(work|works|function|functions)\b/i,
  );

  if (workMatch) {
    const verb = /^(?:work|function)$/i.test(workMatch[2]) ? `${workMatch[2]}s` : workMatch[2];
    return `How ${formatTopic(workMatch[1])} ${verb}`;
  }

  return `How ${formatTopic(value.replace(/^how\s+/i, ""))}`;
}

function createConversationTitle(message) {
  if (typeof message !== "string" || !message.trim()) return "New Conversation";

  const normalized = message.replace(/\s+/g, " ").trim();
  const isMcqRequest = /\b(?:generate|create|make|write|prepare)\b[\s\S]{0,80}\b(?:mcqs?|multiple[\s-]?choice questions?)\b/i
    .test(normalized);

  if (isMcqRequest) {
    const topic = normalized.match(/\b(?:about|on|regarding)\s+(.+?)(?=[?!.]|$)/i)?.[1];
    const subject = topic && formatTopic(topic, 5);
    if (subject) {
      return limitTitle(`${sentenceCase(subject)} MCQs`);
    }
    return "Study Notes MCQs";
  }

  const comparison = normalized.match(
    /\b(?:compare(?:\s+and\s+contrast)?|differences?\s+between)\s+(.+?)\s+(?:and|with)\s+(.+?)(?=\s+(?:in simple (?:words|terms)|for beginners|step by step)\b|[?!.]|$)/i,
  );
  if (comparison) {
    const firstTopic = formatTopic(comparison[1], 4);
    const secondTopic = formatTopic(comparison[2], 4);
    if (firstTopic && secondTopic) {
      return limitTitle(`${sentenceCase(firstTopic)} vs. ${secondTopic}`);
    }
  }

  const studyRequest = normalized.match(
    /\b(study guide|practice questions|flashcards|quiz)\s+(?:about|on|for)\s+(.+?)(?=[?!.]|$)/i,
  );
  if (studyRequest) {
    const topic = formatTopic(studyRequest[2], 6);
    if (topic) {
      const label = studyRequest[1].toLowerCase();
      return limitTitle(`${sentenceCase(topic)} ${label}`);
    }
  }

  const summaryRequest = normalized.match(
    /^(?:please\s+)?(?:(?:can|could|would)\s+you\s+)?(?:summari[sz]e|give me a summary of)\s+(.+)$/i,
  );
  if (summaryRequest) {
    const topic = summaryRequest[1].match(/\b(?:about|on|regarding)\s+(.+?)(?=[?!.]|$)/i)?.[1];
    return topic ? limitTitle(`Summary of ${formatTopic(topic, 5)}`) : "Study Notes Summary";
  }

  const directHowQuestion = normalized.match(/^how\s+(?:(?:does|do|did|can)\s+)?(.+)$/i);
  if (directHowQuestion) return limitTitle(titleForHowQuestion(normalized));

  const explanationTopic = normalized.match(
    /^(?:please\s+)?(?:(?:can|could|would)\s+you\s+)?(?:please\s+)?(?:explain|teach me about|describe|what is|what are|tell me about|help me understand|help me learn about)\s+(.+)$/i,
  )?.[1];
  if (explanationTopic) {
    const cleanSubject = cleanTopic(explanationTopic);
    if (/^how\b/i.test(cleanSubject)) {
      return limitTitle(titleForHowQuestion(cleanSubject));
    }
    const subject = formatTopic(cleanSubject, MAX_TITLE_WORDS - 1);
    if (subject) return limitTitle(`Understanding ${subject}`);
  }

  const aboutTopic = normalized.match(/\b(?:about|on|regarding)\s+(.+?)(?=[?!.]|$)/i)?.[1];
  if (aboutTopic) {
    const topic = formatTopic(aboutTopic.replace(/^how\s+/i, ""));
    if (topic) return limitTitle(sentenceCase(topic));
  }

  const genericTitle = formatTopic(
    normalized
      .replace(/^(?:please\s+)?(?:(?:can|could|would)\s+you\s+)?/i, "")
      .replace(/^(?:i (?:want|need) to|help me|tell me|show me|give me)\s+/i, "")
      .replace(/\s+(?:please|thanks|thank you)\s*$/i, ""),
  );
  return limitTitle(sentenceCase(genericTitle) || "New Conversation");
}

module.exports = { createConversationTitle };
