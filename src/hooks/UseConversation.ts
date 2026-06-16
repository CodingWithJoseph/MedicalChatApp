import {useState} from "react";

export interface RetrievedContext {
    rank: number
    abstract_idx: number
    text: string
    is_ground_truth: boolean
    score?: number
}

export interface RagMetadata {
    approach: string
    retrieval_pool: RetrievedContext[]
    ground_truth_in_pool: boolean
    ground_truth_rank: number | null
}

export interface StreamError {
    type: "error"
    code: string
    message: string
    status_code?: number | null
}

export interface Message {
    role: "user" | "assistant"
    content: string
    metadata?: RagMetadata
    error?: boolean
}

export const useConversation = () => {
    const [messages, setMessages] = useState<Message[]>([])
    const [loading, setLoading] = useState(false)
    const [error, setError] = useState<string | null>(null)

    const updateLastAssistant = (updater: (message: Message) => Message) => {
        setMessages(prev => {
            const updated = [...prev]
            const lastIndex = updated.length - 1
            updated[lastIndex] = updater(updated[lastIndex])
            return updated
        })
    }

    const sendMessage = async (content: string, approach: string = 'hierarchical') => {
        const userMessage: Message = {role: "user", content}
        setMessages(prev => [...prev, userMessage, {role: "assistant", content: "", metadata: undefined}])
        setLoading(true)
        setError(null)

        try {
            const res = await fetch(`https://medicalchatapp-production.up.railway.app/chat`, {
                method: "POST",
                headers: {'Content-Type': 'application/json'},
                body: JSON.stringify({
                    question: content,
                    approach: approach
                })
            })

            if (!res.ok) {
                let message = "The server could not complete the request. Please try again later."
                try {
                    const payload = await res.json()
                    message = payload.message || payload.detail || message
                } catch {}
                updateLastAssistant(last => ({...last, content: message, error: true}))
                setError(message)
                return
            }

            if (!res.body) {
                const message = "The server returned an empty response. Please try again later."
                updateLastAssistant(last => ({...last, content: message, error: true}))
                setError(message)
                return
            }

            const reader = res.body.getReader()
            const decoder = new TextDecoder()

            let buffer = ""
            let receivedContent = false
            let receivedError = false

            const handleStreamError = (streamError: StreamError) => {
                receivedError = true
                updateLastAssistant(last => ({
                    ...last,
                    content: streamError.message,
                    error: true,
                }))
                setError(streamError.message)
            }

            const appendContent = (text: string) => {
                if (!text) return
                receivedContent = true
                updateLastAssistant(last => ({...last, content: last.content + text}))
            }

            const attachMetadata = (metadata: RagMetadata) => {
                updateLastAssistant(last => ({...last, metadata}))
            }

            const handleLine = (line: string) => {
                const jsonStart = line.search(/\{"type":\s*"(rag_metadata|error)"/)

                if (jsonStart !== -1) {
                    appendContent(line.slice(0, jsonStart))

                    try {
                        const parsed = JSON.parse(line.slice(jsonStart))
                        if (parsed.type === "rag_metadata") {
                            attachMetadata(parsed)
                            return
                        }
                        if (parsed.type === "error") {
                            handleStreamError(parsed)
                            return
                        }
                    } catch {}
                }

                try {
                    const parsed = JSON.parse(line)
                    if (parsed.type === "rag_metadata") {
                        attachMetadata(parsed)
                        return
                    }
                    if (parsed.type === "error") {
                        handleStreamError(parsed)
                        return
                    }
                } catch {}

                appendContent(line)
            }

            while (true) {
                const {done, value} = await reader.read()
                if (done) {
                    if (buffer.trim()) {
                        handleLine(buffer)
                    } else if (!receivedContent && !receivedError) {
                        const message = "The AI service did not return a response. Please try again later."
                        updateLastAssistant(last => ({...last, content: message, error: true}))
                        setError(message)
                    }
                    break
                }

                buffer += decoder.decode(value, {stream: true})
                const newlineIdx = buffer.indexOf("\n")

                if (newlineIdx !== -1) {
                    const line = buffer.slice(0, newlineIdx)
                    buffer = buffer.slice(newlineIdx + 1)
                    handleLine(line)
                }
            }
        } catch {
            const message = "Failed to reach the server."
            updateLastAssistant(last => ({...last, content: message, error: true}))
            setError(message)
        } finally {
            setLoading(false)
        }
    }

    return {messages, sendMessage, loading, error}
}
