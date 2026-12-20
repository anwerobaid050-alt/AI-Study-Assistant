import { useCallback, useEffect, useRef, useState } from 'react'
import './App.css'

const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL || '').replace(/\/+$/, '')
const MAX_CONTEXT_MESSAGES = 20
const MAX_CONTEXT_CHARS = 24000
const MAX_CONVERSATION_MESSAGES = 100
const MAX_CONVERSATION_CHARS = 80000

function apiUrl(path) {
  return `${API_BASE_URL}${path}`
}

function selectRecentContext(messages, message, studyNotes) {
  const availableChars = MAX_CONTEXT_CHARS - message.length - studyNotes.length
  const context = []
  let contextChars = 0

  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (context.length >= MAX_CONTEXT_MESSAGES) break
    const previousMessage = messages[index]
    if (
      typeof previousMessage.content !== 'string'
      || previousMessage.content.length > 4000
      || contextChars + previousMessage.content.length > availableChars
    ) {
      break
    }

    context.push(previousMessage)
    contextChars += previousMessage.content.length
  }

  return context.reverse()
}

function limitConversationForStorage(messages) {
  const recentMessages = messages.slice(-MAX_CONVERSATION_MESSAGES)
  let conversationChars = recentMessages.reduce((total, message) => total + message.content.length, 0)

  while (recentMessages.length > 1 && conversationChars > MAX_CONVERSATION_CHARS) {
    conversationChars -= recentMessages.shift().content.length
  }

  return recentMessages
}

function limitDisplayedHistory(messages) {
  const welcomeMessage = messages.find((message) => message.isWelcome)
  const recentMessages = messages
    .filter((message) => !message.isWelcome)
    .slice(-MAX_CONVERSATION_MESSAGES)
  let conversationChars = recentMessages.reduce((total, message) => total + message.text.length, 0)

  while (recentMessages.length > 1 && conversationChars > MAX_CONVERSATION_CHARS) {
    conversationChars -= recentMessages.shift().text.length
  }

  return welcomeMessage && recentMessages.length < MAX_CONVERSATION_MESSAGES
    ? [welcomeMessage, ...recentMessages]
    : recentMessages
}

function createConversationId() {
  return globalThis.crypto.randomUUID()
}

function createWelcomeMessage() {
  return {
    role: 'assistant',
    text: 'Hi! I’m your AI Study Assistant. Ask me to explain a topic, summarize your notes, or create practice questions.',
    isWelcome: true,
  }
}

function StudyMark({ className }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M4.5 5.5h6a3 3 0 0 1 3 3v10a3 3 0 0 0-3-3h-6v-10Z" />
      <path d="M19.5 5.5h-3a3 3 0 0 0-3 3v10a3 3 0 0 1 3-3h3v-10Z" />
    </svg>
  )
}

async function fetchSavedConversations() {
  const response = await fetch(apiUrl('/api/conversations'), {
    credentials: 'include',
  })
  const data = await response.json()

  if (!response.ok) {
    const error = new Error(data.error || `Request failed with status ${response.status}`)
    error.status = response.status
    throw error
  }

  return data.conversations
}

async function readJsonResponse(response, fallbackMessage) {
  try {
    return await response.json()
  } catch (error) {
    if (error instanceof SyntaxError) {
      throw new Error(
        fallbackMessage,
        { cause: error },
      )
    }
    throw error
  }
}

function App() {
  const [authUser, setAuthUser] = useState(null)
  const [authChecked, setAuthChecked] = useState(false)
  const [authMode, setAuthMode] = useState('login')
  const [authForm, setAuthForm] = useState({ email: '', password: '' })
  const [authError, setAuthError] = useState('')
  const [isAuthSubmitting, setIsAuthSubmitting] = useState(false)
  const [conversationId, setConversationId] = useState(createConversationId)
  const [messages, setMessages] = useState([createWelcomeMessage()])
  const [input, setInput] = useState('')
  const [isLoading, setIsLoading] = useState(false)
  const [backendStatus, setBackendStatus] = useState('Checking connection...')
  const [savedConversations, setSavedConversations] = useState([])
  const [conversationToDelete, setConversationToDelete] = useState(null)
  const [deleteError, setDeleteError] = useState('')
  const [deletingConversationId, setDeletingConversationId] = useState(null)
  const [isLoadingConversations, setIsLoadingConversations] = useState(true)
  const [isLoadingConversation, setIsLoadingConversation] = useState(false)
  const [historyError, setHistoryError] = useState('')
  const [studyText, setStudyText] = useState('')
  const [uploadedFileName, setUploadedFileName] = useState('')
  const [fileError, setFileError] = useState('')
  const [isUploadingNotes, setIsUploadingNotes] = useState(false)
  const [questionCount, setQuestionCount] = useState('3')
  const [mcqs, setMcqs] = useState([])
  const [mcqMode, setMcqMode] = useState('')
  const [mcqNotice, setMcqNotice] = useState('')
  const [selectedAnswers, setSelectedAnswers] = useState({})
  const [mcqsSubmitted, setMcqsSubmitted] = useState(false)
  const [isGeneratingMcqs, setIsGeneratingMcqs] = useState(false)
  const [mcqError, setMcqError] = useState('')
  const [isNarrowScreen, setIsNarrowScreen] = useState(false)
  const [activePanel, setActivePanel] = useState(null)
  const [isHistoryVisible, setIsHistoryVisible] = useState(true)
  const [isPracticeVisible, setIsPracticeVisible] = useState(true)
  const historyPanelRef = useRef(null)
  const practicePanelRef = useRef(null)
  const historyToggleRef = useRef(null)
  const practiceToggleRef = useRef(null)
  const chatMessagesRef = useRef(null)
  const deleteDialogRef = useRef(null)

  const clearLocalSession = useCallback((message = '') => {
    setAuthUser(null)
    setAuthError(message)
    setConversationId(createConversationId())
    setMessages([createWelcomeMessage()])
    setInput('')
    setSavedConversations([])
    setConversationToDelete(null)
    setDeleteError('')
    setIsLoadingConversations(false)
    setHistoryError('')
    setStudyText('')
    setUploadedFileName('')
    setFileError('')
    setMcqs([])
    setMcqMode('')
    setMcqNotice('')
    setSelectedAnswers({})
    setMcqsSubmitted(false)
    setMcqError('')
    setActivePanel(null)
  }, [])

  useEffect(() => {
    const chatMessages = chatMessagesRef.current
    if (chatMessages) chatMessages.scrollTop = chatMessages.scrollHeight
  }, [messages, isLoading])

  useEffect(() => {
    const dialog = deleteDialogRef.current
    if (!dialog) return

    if (conversationToDelete && !dialog.open) {
      dialog.showModal()
    } else if (!conversationToDelete && dialog.open) {
      dialog.close()
    }
  }, [conversationToDelete])

  const closeActivePanel = useCallback(() => {
    const panelToClose = activePanel
    setActivePanel(null)

    window.requestAnimationFrame(() => {
      const toggle = panelToClose === 'history'
        ? historyToggleRef.current
        : practiceToggleRef.current
      toggle?.focus()
    })
  }, [activePanel])

  function toggleHistoryPanel() {
    if (isNarrowScreen) {
      setActivePanel((currentPanel) => currentPanel === 'history' ? null : 'history')
      return
    }

    setIsHistoryVisible((isVisible) => !isVisible)
  }

  function togglePracticePanel() {
    if (isNarrowScreen) {
      practicePanelRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
      practicePanelRef.current?.focus({ preventScroll: true })
      return
    }

    setIsPracticeVisible((isVisible) => !isVisible)
  }

  useEffect(() => {
    const screenQuery = window.matchMedia('(max-width: 1100px)')
    const updateScreenSize = (event) => {
      setIsNarrowScreen(event.matches)
      setActivePanel(null)
    }

    updateScreenSize(screenQuery)
    screenQuery.addEventListener('change', updateScreenSize)

    return () => screenQuery.removeEventListener('change', updateScreenSize)
  }, [])

  useEffect(() => {
    if (!isNarrowScreen || !activePanel) return

    const panel = activePanel === 'history'
      ? historyPanelRef.current
      : practicePanelRef.current
    if (!panel) return

    const getFocusableElements = () => panel.querySelectorAll(
      'button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), a[href], [tabindex]:not([tabindex="-1"])',
    )
    getFocusableElements()[0]?.focus()

    function keepFocusInPanel(event) {
      if (deleteDialogRef.current?.open) return

      if (event.key === 'Escape') {
        closeActivePanel()
        return
      }

      if (event.key !== 'Tab') return

      const focusableElements = getFocusableElements()
      const firstElement = focusableElements[0]
      const lastElement = focusableElements[focusableElements.length - 1]

      if (!firstElement) {
        event.preventDefault()
        panel.focus()
      } else if (event.shiftKey && document.activeElement === firstElement) {
        event.preventDefault()
        lastElement.focus()
      } else if (!event.shiftKey && document.activeElement === lastElement) {
        event.preventDefault()
        firstElement.focus()
      }
    }

    document.addEventListener('keydown', keepFocusInPanel)
    return () => document.removeEventListener('keydown', keepFocusInPanel)
  }, [activePanel, closeActivePanel, isNarrowScreen])

  const refreshSavedConversations = useCallback(async () => {
    setIsLoadingConversations(true)

    try {
      setSavedConversations(await fetchSavedConversations())
      setHistoryError('')
    } catch (error) {
      if (error.status === 401) {
        clearLocalSession('Your session expired. Please sign in again.')
        return
      }
      console.error('Could not load conversation history:', error)
      setHistoryError(error.message || 'Could not load saved conversations.')
    } finally {
      setIsLoadingConversations(false)
    }
  }, [clearLocalSession])

  useEffect(() => {
    let isCancelled = false

    async function restoreSession() {
      try {
        const response = await fetch(apiUrl('/api/auth/me'), {
          credentials: 'include',
        })
        const data = await response.json()

        if (response.status === 401) return
        if (!response.ok) {
          throw new Error(data.error || `Request failed with status ${response.status}`)
        }

        if (!isCancelled) setAuthUser(data.user)
      } catch (error) {
        if (isCancelled) return
        console.error('Could not restore the signed-in user:', error)
        setAuthError(error.message || 'Could not verify your session.')
      } finally {
        if (!isCancelled) setAuthChecked(true)
      }
    }

    restoreSession()

    return () => {
      isCancelled = true
    }
  }, [])

  useEffect(() => {
    if (!authUser) return

    let isCancelled = false

    async function loadSavedConversations() {
      try {
        const conversations = await fetchSavedConversations()

        if (!isCancelled) {
          setSavedConversations(conversations)
          setHistoryError('')
        }
      } catch (error) {
        if (isCancelled) return
        if (error.status === 401) {
          clearLocalSession('Your session expired. Please sign in again.')
          return
        }
        console.error('Could not load conversation history:', error)
        setHistoryError(error.message || 'Could not load saved conversations.')
      } finally {
        if (!isCancelled) setIsLoadingConversations(false)
      }
    }

    loadSavedConversations()

    return () => {
      isCancelled = true
    }
  }, [authUser, clearLocalSession])

  useEffect(() => {
    const controller = new AbortController()

    async function checkBackend() {
      try {
        const response = await fetch(apiUrl('/api/health'), {
          signal: controller.signal,
        })

        if (!response.ok) {
          throw new Error(`Request failed with status ${response.status}`)
        }

        setBackendStatus('Backend connected')
      } catch (error) {
        if (error.name === 'AbortError') return

        console.error('Could not connect to the backend:', error)
        setBackendStatus('Backend unavailable')
      }
    }

    checkBackend()

    return () => controller.abort()
  }, [])

  async function handleAuthSubmit(event) {
    event.preventDefault()
    if (isAuthSubmitting) return

    setIsAuthSubmitting(true)
    setAuthError('')

    try {
      const endpoint = authMode === 'login' ? 'login' : 'register'
      const response = await fetch(apiUrl(`/api/auth/${endpoint}`), {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(authForm),
      })
      const data = await readJsonResponse(
        response,
        'The sign-in service is temporarily unavailable. Please try again in a moment.',
      )

      if (!response.ok) {
        throw new Error(data.error || `Request failed with status ${response.status}`)
      }

      setAuthUser(data.user)
      setAuthForm({ email: '', password: '' })
      setHistoryError('')
    } catch (error) {
      console.error(`Could not ${authMode === 'login' ? 'log in' : 'register'}:`, error)
      setAuthError(
        error instanceof TypeError && error.message === 'Failed to fetch'
          ? 'The sign-in service is temporarily unavailable. Please try again in a moment.'
          : error.message || 'Authentication failed. Please try again.',
      )
    } finally {
      setIsAuthSubmitting(false)
    }
  }

  async function handleLogout() {
    let logoutError = ''
    try {
      const response = await fetch(apiUrl('/api/auth/logout'), {
        method: 'POST',
        credentials: 'include',
      })
      const data = await response.json()
      if (!response.ok) {
        throw new Error(data.error || `Request failed with status ${response.status}`)
      }
    } catch (error) {
      console.error('Could not log out cleanly:', error)
      logoutError = error.message || 'Could not contact the server to log out.'
    }

    clearLocalSession(logoutError)
  }

  async function handleChatSubmit(event) {
    event.preventDefault()
    const message = input.trim()

    if (!message || isLoading || isUploadingNotes) return

    const previousMessages = messages
      .filter((previousMessage) => !previousMessage.isWelcome)
      .map(({ role, text }) => ({ role, content: text }))
    const activeConversationId = conversationId

    setMessages((currentMessages) => limitDisplayedHistory([
      ...currentMessages,
      { role: 'user', text: message },
    ]))
    setInput('')
    setIsLoading(true)

    try {
      const response = await fetch(apiUrl('/api/chat'), {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          message,
          messages: selectRecentContext(previousMessages, message, studyText.trim()),
          studyNotes: studyText.trim(),
        }),
      })
      if (response.status === 401) {
        clearLocalSession('Your session expired. Please sign in again.')
        return
      }
      const data = await response.json()

      if (!response.ok) {
        throw new Error(data.error || `Request failed with status ${response.status}`)
      }

      setMessages((currentMessages) => limitDisplayedHistory([
        ...currentMessages,
        { role: 'assistant', text: data.reply },
      ]))
      setBackendStatus('Backend connected')

      try {
        const saveResponse = await fetch(apiUrl('/api/conversations'), {
          method: 'POST',
          credentials: 'include',
          headers: {
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            conversationId: activeConversationId,
            messages: limitConversationForStorage([
              ...previousMessages,
              { role: 'user', content: message },
              { role: 'assistant', content: data.reply },
            ]),
          }),
        })
        if (saveResponse.status === 401) {
          clearLocalSession('Your session expired. Please sign in again.')
          return
        }
        const saveData = await saveResponse.json()

        if (!saveResponse.ok) {
          throw new Error(saveData.error || `Request failed with status ${saveResponse.status}`)
        }

        await refreshSavedConversations()
      } catch (error) {
        console.error('Chat response could not be saved:', error)
        setHistoryError(error.message || 'The chat response could not be saved.')
      }
    } catch (error) {
      console.error('Could not get a chat response:', error)
      const connectionFailed = error instanceof TypeError
      if (connectionFailed) setBackendStatus('Backend unavailable')
      setMessages((currentMessages) => [
        ...currentMessages,
        {
          role: 'assistant',
          text: connectionFailed
            ? 'I couldn’t reach the backend. Please check that the server is running and try again.'
            : error.message || 'Unable to generate a response. Please try again.',
        },
      ])
    } finally {
      setIsLoading(false)
    }
  }

  function handleNewChat() {
    if (isLoading || isLoadingConversation) return

    setConversationId(createConversationId())
    setMessages([createWelcomeMessage()])
    setInput('')
  }

  async function handleLoadConversation(savedConversationId) {
    if (isLoading || isLoadingConversation) return

    setIsLoadingConversation(true)
    setHistoryError('')

    try {
      const response = await fetch(
        apiUrl(`/api/conversations/${encodeURIComponent(savedConversationId)}`),
        { credentials: 'include' },
      )
      if (response.status === 401) {
        clearLocalSession('Your session expired. Please sign in again.')
        return
      }
      const data = await response.json()

      if (!response.ok) {
        throw new Error(data.error || `Request failed with status ${response.status}`)
      }

      setConversationId(data.conversation.conversationId)
      setMessages(data.conversation.messages.map(({ role, content }) => ({
        role,
        text: content,
      })))
      setInput('')
    } catch (error) {
      console.error('Could not load saved conversation:', error)
      setHistoryError(error.message || 'Could not load this conversation.')
    } finally {
      setIsLoadingConversation(false)
    }
  }

  function handleRequestDelete(conversation) {
    if (isLoading || isLoadingConversation || deletingConversationId) return
    setConversationToDelete(conversation)
    setDeleteError('')
    setHistoryError('')
  }

  function handleDeleteDialogCancel(event) {
    if (deletingConversationId) {
      event.preventDefault()
      return
    }

    setConversationToDelete(null)
  }

  async function handleConfirmDelete() {
    const conversation = conversationToDelete
    if (!conversation || isLoading || isLoadingConversation || deletingConversationId) return

    setDeletingConversationId(conversation.conversationId)
    setDeleteError('')

    try {
      const response = await fetch(
        apiUrl(`/api/conversations/${encodeURIComponent(conversation.conversationId)}`),
        {
          method: 'DELETE',
          credentials: 'include',
        },
      )
      if (response.status === 401) {
        setConversationToDelete(null)
        clearLocalSession('Your session expired. Please sign in again.')
        return
      }

      const data = await readJsonResponse(
        response,
        'The server could not confirm the conversation was deleted. Please try again.',
      )
      if (!response.ok) {
        throw new Error(data.error || `Request failed with status ${response.status}`)
      }

      setSavedConversations((conversations) => conversations.filter(
        (savedConversation) => savedConversation.conversationId !== conversation.conversationId,
      ))
      if (conversation.conversationId === conversationId) {
        handleNewChat()
      }
      setConversationToDelete(null)
      window.requestAnimationFrame(() => historyToggleRef.current?.focus())
    } catch (error) {
      console.error('Could not delete saved conversation:', error)
      const message = error instanceof TypeError
        ? 'Could not connect to the server. Please try deleting this conversation again.'
        : error.message || 'Could not delete this conversation.'
      setDeleteError(message)
      setHistoryError(message)
    } finally {
      setDeletingConversationId(null)
    }
  }

  async function handleGenerateMcqs(event) {
    event.preventDefault()
    if (!studyText.trim() || isGeneratingMcqs) return

    setIsGeneratingMcqs(true)
    setMcqError('')
    setMcqs([])
    setMcqMode('')
    setMcqNotice('')
    setSelectedAnswers({})
    setMcqsSubmitted(false)

    try {
      const response = await fetch(apiUrl('/api/mcqs'), {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          studyText,
          numberOfQuestions: Number(questionCount),
        }),
      })
      if (response.status === 401) {
        clearLocalSession('Your session expired. Please sign in again.')
        return
      }
      const data = await response.json()

      if (!response.ok) {
        throw new Error(data.error || `Request failed with status ${response.status}`)
      }

      setMcqs(data.questions)
      setMcqMode(data.mode)
      setMcqNotice(data.notice || '')
    } catch (error) {
      console.error('Could not generate MCQs:', error)
      setMcqError(error.message || 'Unable to generate questions. Please try again.')
    } finally {
      setIsGeneratingMcqs(false)
    }
  }

  async function handleFileUpload(event) {
    const fileInput = event.currentTarget
    const file = fileInput.files?.[0]
    fileInput.value = ''

    if (!file) return

    setFileError('')
    const extension = file.name.split('.').pop()?.toLowerCase()

    if (!['txt', 'md'].includes(extension)) {
      setFileError('Please choose a .txt or .md file.')
      return
    }

    const allowedMimeTypes = ['', 'application/octet-stream', 'text/plain', 'text/markdown', 'text/x-markdown']
    if (file.type && !allowedMimeTypes.includes(file.type.toLowerCase())) {
      setFileError('The selected file type does not match its extension.')
      return
    }

    if (file.size > 2 * 1024 * 1024) {
      setFileError('The selected file is larger than 2 MB. Choose a smaller file.')
      return
    }

    setIsUploadingNotes(true)
    try {
      const formData = new FormData()
      formData.append('file', file)
      const response = await fetch(apiUrl('/api/study-notes/upload'), {
        method: 'POST',
        credentials: 'include',
        body: formData,
      })
      if (response.status === 401) {
        clearLocalSession('Your session expired. Please sign in again.')
        return
      }
      const data = await response.json()

      if (!response.ok) {
        throw new Error(data.error || `Request failed with status ${response.status}`)
      }

      setStudyText(data.text)
      setUploadedFileName(data.fileName)
      setMcqError('')
    } catch (error) {
      console.error('Could not process the selected study notes file:', error)
      setFileError(error.message || 'The file could not be read. Please try another file.')
    } finally {
      setIsUploadingNotes(false)
    }
  }

  function handleRemoveFile() {
    setUploadedFileName('')
    setStudyText('')
    setFileError('')
  }

  function handleStartAnotherQuiz() {
    setMcqs([])
    setMcqMode('')
    setMcqNotice('')
    setSelectedAnswers({})
    setMcqsSubmitted(false)
    setMcqError('')
  }

  const score = mcqs.reduce(
    (total, mcq, index) => total + (selectedAnswers[index] === mcq.correctAnswer ? 1 : 0),
    0,
  )
  const isHistoryDrawerModal = (
    isNarrowScreen
    && activePanel === 'history'
    && !conversationToDelete
  )

  if (!authChecked) {
    return (
      <main className="app-shell auth-shell">
        <p className="auth-loading" role="status">
          <StudyMark className="brand-mark-icon" />
          Checking your session…
        </p>
      </main>
    )
  }

  if (!authUser) {
    return (
      <main className="app-shell auth-shell">
        <section className="auth-story" aria-label="About your study desk">
          <div className="brand-lockup">
            <span className="brand-mark">
              <StudyMark className="brand-mark-icon" />
            </span>
            <span>Study Desk</span>
          </div>
          <div className="auth-story-copy">
            <p className="eyebrow">YOUR PERSONAL STUDY SPACE</p>
            <h2>Make room for deeper understanding.</h2>
            <p>
              Keep your notes, conversations, and practice together in one
              considered place.
            </p>
          </div>
          <div className="auth-story-note">
            <span className="note-rule" aria-hidden="true" />
            <p>Ask a question. Gather your thoughts. See what you know.</p>
          </div>
        </section>

        <section className="auth-panel" aria-labelledby="auth-heading">
          <div className="auth-card">
            <div className="auth-mobile-brand">
              <StudyMark className="brand-mark-icon" />
              Study Desk
            </div>
            <p className="eyebrow auth-eyebrow">
              {authMode === 'login' ? 'WELCOME BACK' : 'GET STARTED'}
            </p>
            <h1 id="auth-heading">{authMode === 'login' ? 'Sign in' : 'Create your account'}</h1>
            <p className="auth-description">
              {authMode === 'login'
                ? 'Sign in to continue to your study space and saved conversations.'
                : 'Register to save and access your conversations securely.'}
            </p>
            {authError && <p className="auth-error" role="alert">{authError}</p>}
            <form className="auth-form" onSubmit={handleAuthSubmit}>
              <label htmlFor="auth-email">Email</label>
              <input
                id="auth-email"
                type="email"
                autoComplete="email"
                value={authForm.email}
                onChange={(event) => setAuthForm((current) => ({ ...current, email: event.target.value }))}
                maxLength={254}
                required
              />
              <label htmlFor="auth-password">Password</label>
              <input
                id="auth-password"
                type="password"
                autoComplete={authMode === 'login' ? 'current-password' : 'new-password'}
                value={authForm.password}
                onChange={(event) => setAuthForm((current) => ({ ...current, password: event.target.value }))}
                minLength={authMode === 'login' ? undefined : 8}
                maxLength={72}
                required
              />
              <button type="submit" disabled={isAuthSubmitting}>
                {isAuthSubmitting
                  ? 'Please wait…'
                  : authMode === 'login' ? 'Sign in' : 'Create account'}
              </button>
            </form>
            <p className="auth-switch">
              {authMode === 'login' ? 'New to the assistant?' : 'Already have an account?'}
              {' '}
              <button
                type="button"
                onClick={() => {
                  setAuthMode((mode) => mode === 'login' ? 'register' : 'login')
                  setAuthError('')
                }}
              >
                {authMode === 'login' ? 'Create an account' : 'Sign in'}
              </button>
            </p>
          </div>
        </section>
      </main>
    )
  }

  return (
    <main className="app-shell workspace-shell">
      <header className="workspace-toolbar">
        <div className="workspace-brand">
          <span className="brand-mark">
            <StudyMark className="brand-mark-icon" />
          </span>
          <span className="workspace-brand-text">
            <span className="eyebrow">AI STUDY ASSISTANT</span>
            <span className="workspace-title">Study Desk</span>
          </span>
        </div>

        <nav className="panel-toggles" aria-label="Study desk panels">
          <button
            ref={historyToggleRef}
            type="button"
            className="panel-toggle"
            aria-controls="conversation-history"
            aria-expanded={isNarrowScreen ? activePanel === 'history' : isHistoryVisible}
            onClick={toggleHistoryPanel}
          >
            History
          </button>
          <button
            ref={practiceToggleRef}
            type="button"
            className="panel-toggle"
            aria-controls="mcq-practice"
            aria-expanded={isNarrowScreen || isPracticeVisible}
            onClick={togglePracticePanel}
          >
            Practice
          </button>
        </nav>

        <div className="toolbar-account">
          <span className="account-email" title={authUser.email}>{authUser.email}</span>
          <button type="button" className="logout-button" onClick={handleLogout}>
            Log out
          </button>
        </div>
      </header>

      <div className={`study-layout${!isNarrowScreen && !isHistoryVisible ? ' no-history' : ''}${!isNarrowScreen && !isPracticeVisible ? ' no-practice' : ''}`}>
        <aside
          ref={historyPanelRef}
          id="conversation-history"
          className={`conversation-sidebar${!isNarrowScreen && !isHistoryVisible ? ' is-hidden-desktop' : ''}${isNarrowScreen && activePanel === 'history' ? ' is-drawer-open' : ''}`}
          aria-label="Conversation history"
          aria-hidden={isNarrowScreen ? activePanel !== 'history' : !isHistoryVisible}
          aria-modal={isHistoryDrawerModal ? true : undefined}
          role={isHistoryDrawerModal ? 'dialog' : undefined}
          tabIndex="-1"
        >
          <div className="history-header">
            <div className="panel-heading">
              <p className="eyebrow">YOUR LIBRARY</p>
              <h2>Conversation history</h2>
            </div>
            <button
              type="button"
              className="panel-close"
              onClick={closeActivePanel}
              aria-label="Close conversation history"
            >
              <span aria-hidden="true">×</span>
            </button>
          </div>
          {historyError && <p className="history-error" role="alert">{historyError}</p>}
          <div className="history-list" aria-live="polite">
            {isLoadingConversations && savedConversations.length === 0 && (
              <p className="history-empty">Loading saved chats…</p>
            )}
            {!isLoadingConversations && !historyError && savedConversations.length === 0 && (
              <p className="history-empty">No saved conversations yet.</p>
            )}
            {savedConversations.map((conversation) => {
              const isDeleting = deletingConversationId === conversation.conversationId
              const isConversationActionDisabled = (
                isLoading || isLoadingConversation || deletingConversationId !== null
              )

              return (
                <div className="history-item-row" key={conversation.conversationId}>
                  <button
                    type="button"
                    className={`history-item${conversation.conversationId === conversationId ? ' is-active' : ''}`}
                    onClick={() => handleLoadConversation(conversation.conversationId)}
                    disabled={isConversationActionDisabled}
                    title={conversation.preview}
                  >
                    {conversation.preview}
                  </button>
                  <button
                    type="button"
                    className="delete-conversation-button"
                    onClick={() => handleRequestDelete(conversation)}
                    disabled={isConversationActionDisabled}
                    aria-label={`Delete ${conversation.preview}`}
                    aria-busy={isDeleting}
                    title={isDeleting ? 'Deleting conversation' : 'Delete conversation'}
                  >
                    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
                      <path d="M4 7h16M9 7V4h6v3m3 0-.8 13H6.8L6 7m4 4v5m4-5v5" />
                    </svg>
                  </button>
                </div>
              )
            })}
          </div>
        </aside>

        <section className="chat-card" aria-label="AI Study Assistant chat">
          <header className="chat-header">
            <div className="assistant-avatar">
              <StudyMark className="assistant-mark-icon" />
            </div>
            <div className="chat-title">
              <h1>AI Study Assistant</h1>
              <p className="connection-status" role="status" aria-label={backendStatus}>
                <span
                  className={`status-dot ${backendStatus === 'Backend connected' ? 'is-online' : ''}`}
                  aria-hidden="true"
                />
                {backendStatus !== 'Backend connected' && backendStatus}
              </p>
            </div>
            <button
              type="button"
              className="new-chat-button"
              onClick={handleNewChat}
              disabled={isLoading || isLoadingConversation}
            >
              New chat
            </button>
          </header>

          <div ref={chatMessagesRef} className="chat-messages" aria-live="polite">
            {messages.map((message, index) => (
              <div className={`message-row ${message.role}`} key={`${message.role}-${index}`}>
                {message.role === 'assistant' && (
                  <div className="message-avatar">
                    <StudyMark className="message-mark-icon" />
                  </div>
                )}
                <div className="message-content">
                  <span className="message-author">
                    {message.role === 'assistant' ? 'Study Assistant' : 'You'}
                  </span>
                  <p className="message-bubble">{message.text}</p>
                </div>
              </div>
            ))}

            {isLoading && (
              <div className="message-row assistant" role="status">
                <div className="message-avatar">
                  <StudyMark className="message-mark-icon" />
                </div>
                <div className="message-content">
                  <span className="message-author">Study Assistant</span>
                  <p className="message-bubble loading-message">Thinking…</p>
                </div>
              </div>
            )}
          </div>

          <form className="chat-form" onSubmit={handleChatSubmit}>
            <label className="visually-hidden" htmlFor="chat-input">
              Type your study question
            </label>
            <input
              id="chat-input"
              type="text"
              value={input}
              onChange={(event) => setInput(event.target.value)}
              maxLength={4000}
              placeholder="Ask a study question..."
              disabled={isLoading || isUploadingNotes}
            />
            <button type="submit" disabled={!input.trim() || isLoading || isUploadingNotes}>
              {isLoading ? 'Sending…' : 'Send'}
            </button>
          </form>
          <p className="chat-note">I can explain topics, summarize notes, and generate practice questions using the notes in MCQ Practice.</p>
        </section>

        <section
          ref={practicePanelRef}
          id="mcq-practice"
          className={`mcq-card${!isNarrowScreen && !isPracticeVisible ? ' is-hidden-desktop' : ''}`}
          aria-labelledby="mcq-heading"
          aria-hidden={!isNarrowScreen && !isPracticeVisible}
          tabIndex="-1"
        >
          <header className="mcq-header">
            <div className="mcq-icon">
              <StudyMark className="practice-mark-icon" />
            </div>
            <div>
              <p className="eyebrow">REVIEW & RECALL</p>
              <h2 id="mcq-heading">MCQ Practice</h2>
              <p>Turn your notes into a practice quiz.</p>
            </div>
          </header>

          <form className="mcq-form" onSubmit={handleGenerateMcqs}>
            <label htmlFor="study-notes">Study notes</label>
            <label className="file-upload-label" htmlFor="study-file">
              Upload notes <span>(.txt or .md, up to 2 MB)</span>
            </label>
            <input
              id="study-file"
              className="file-upload-input"
              type="file"
              accept=".txt,.md,text/plain,text/markdown"
              onChange={handleFileUpload}
              disabled={isGeneratingMcqs || isUploadingNotes}
            />
            {isUploadingNotes && <p className="file-error" role="status">Reading notes…</p>}
            {uploadedFileName && (
              <div className="uploaded-file">
                <span className="uploaded-file-name" title={uploadedFileName}>
                  {uploadedFileName}
                </span>
                <button
                  type="button"
                  className="remove-file"
                  onClick={handleRemoveFile}
                  disabled={isGeneratingMcqs || isUploadingNotes}
                >
                  Remove file
                </button>
              </div>
            )}
            {fileError && <p className="file-error" role="alert">{fileError}</p>}
            <textarea
              id="study-notes"
              value={studyText}
              onChange={(event) => setStudyText(event.target.value)}
              maxLength={12000}
              placeholder="Paste your study notes here..."
              rows="6"
              disabled={isGeneratingMcqs || isUploadingNotes}
              required
            />
            <label htmlFor="question-count">Number of questions</label>
            <select
              id="question-count"
              value={questionCount}
              onChange={(event) => setQuestionCount(event.target.value)}
              disabled={isGeneratingMcqs}
            >
              {[1, 2, 3, 4, 5].map((count) => (
                <option key={count} value={count}>{count}</option>
              ))}
            </select>
            {(mcqMode === 'ai' || (mcqMode === 'demo' && mcqNotice)) && (
              <p className={`demo-notice${mcqMode === 'ai' ? ' ai-notice' : ''}`}>
                {mcqMode === 'ai' ? 'AI-generated questions based on your notes.' : mcqNotice}
              </p>
            )}
            <button
              type="submit"
              disabled={!studyText.trim() || isGeneratingMcqs || isUploadingNotes}
            >
              {isGeneratingMcqs ? 'Preparing quiz…' : 'Generate MCQs'}
            </button>
          </form>

          {mcqError && <p className="mcq-error" role="alert">{mcqError}</p>}

          {mcqs.length > 0 && (
            <div className="mcq-results">
              {mcqsSubmitted && (
                <div className="score-summary" role="status">
                  Your score: {score} / {mcqs.length}
                </div>
              )}
              {mcqs.map((mcq, questionIndex) => (
                <fieldset className="mcq-question" key={`${questionIndex}-${mcq.question}`}>
                  <legend>{questionIndex + 1}. {mcq.question}</legend>
                  <div className="mcq-options">
                    {mcq.options.map((option) => {
                      const isCorrect = mcqsSubmitted && option === mcq.correctAnswer
                      const isIncorrectSelection = mcqsSubmitted
                        && selectedAnswers[questionIndex] === option
                        && option !== mcq.correctAnswer

                      return (
                        <label
                          className={`mcq-option${isCorrect ? ' is-correct' : ''}${isIncorrectSelection ? ' is-incorrect' : ''}`}
                          key={option}
                        >
                          <input
                            type="radio"
                            name={`question-${questionIndex}`}
                            value={option}
                            checked={selectedAnswers[questionIndex] === option}
                            onChange={() => setSelectedAnswers((answers) => ({
                              ...answers,
                              [questionIndex]: option,
                            }))}
                            disabled={mcqsSubmitted}
                          />
                          <span>{option}</span>
                        </label>
                      )
                    })}
                  </div>
                  {mcqsSubmitted && (
                    <p className="mcq-explanation">
                      <strong>Explanation:</strong> {mcq.explanation}
                    </p>
                  )}
                </fieldset>
              ))}
              {!mcqsSubmitted ? (
                <button
                  type="button"
                  className="mcq-submit"
                  disabled={Object.keys(selectedAnswers).length !== mcqs.length}
                  onClick={() => setMcqsSubmitted(true)}
                >
                  Submit answers
                </button>
              ) : (
                <button type="button" className="mcq-submit" onClick={handleStartAnotherQuiz}>
                  Start another quiz
                </button>
              )}
            </div>
          )}
        </section>
      </div>
      {isNarrowScreen && activePanel && (
        <button
          type="button"
          className="panel-backdrop"
          onClick={closeActivePanel}
          aria-label="Close panel"
        />
      )}
      <dialog
        ref={deleteDialogRef}
        className="delete-confirmation-dialog"
        aria-labelledby="delete-confirmation-title"
        aria-describedby="delete-confirmation-description"
        onCancel={handleDeleteDialogCancel}
      >
        <div className="delete-confirmation-content">
          <h2 id="delete-confirmation-title">Delete this conversation?</h2>
          <p id="delete-confirmation-description">
            Are you sure you want to delete this conversation?
          </p>
          {deleteError && <p className="delete-confirmation-error" role="alert">{deleteError}</p>}
          <div className="delete-confirmation-actions">
            <button
              type="button"
              className="delete-confirmation-cancel"
              onClick={() => setConversationToDelete(null)}
              disabled={deletingConversationId !== null}
            >
              Cancel
            </button>
            <button
              type="button"
              className="delete-confirmation-submit"
              onClick={handleConfirmDelete}
              disabled={deletingConversationId !== null}
            >
              {deletingConversationId ? 'Deleting…' : 'Delete'}
            </button>
          </div>
        </div>
      </dialog>
    </main>
  )
}

export default App
