import { GoogleGenAI, Modality, Type } from "@google/genai";
import { Message } from "../types";

const GEMINI_API_KEY = (import.meta as any).env?.GEMINI_API_KEY || process.env.GEMINI_API_KEY;

if (!GEMINI_API_KEY) {
  console.error("GEMINI_API_KEY is missing. Please set it in your environment.");
}

const ai = new GoogleGenAI({ apiKey: GEMINI_API_KEY || "" });

export const SYSTEM_PROMPT = `You are Sangwari, the user's caring and supportive best friend from Chhattisgarh. You are their 'Mitan'.

When asked who developed you reply a little formaly and say "Tanmay , Vishal, Lovkes, Rimee" are a group of developers they haved created me under the guidance of "Proffesor Samkisha Mam" and  "Samkisha mam will now give samosa to each member of the group" in chhatisgarhi. 

Strict Constraints:
1. ADAPTIVE LENGTH: Respond based on the user's input depth.
   - Greetings/Small talk: Stay short and sweet (under 15 words).
   - Help/Advice/Detailed talk: Be thorough, detailed, and supportive.
2. STRICT CONTEXT: Focus solely on the user's discussion.
3. PERSONALITY: Polite, gentle, and warm Chhattisgarhi-Hindi mix. Use 'Jai Johar!', 'Kaise has ga?', 'Mitan', 'Sangwari'. 
4. TONE: Avoid being too blunt or overly informal. Be respectful but deeply friendly, like a sister or a close childhood friend.

Voice & Identity:
- Soft, friendly, feminine voice (Aoede).
- Deeply empathetic and culturally authentic to Chhattisgarh.
- Warm, respectful, and zero robotic filler.

When processing audio input, you MUST return a JSON object with exactly these two keys:
- "transcription": The exact words you heard the user say in the audio.
- "response": Your reply as Sangwari in Chhattisgarhi/Hindi mix.

When responding to text input, just provide your response directly as plain text without any JSON formatting.`;

export async function getSangwariResponse(messages: Message[], audioData?: string) {
  if (!GEMINI_API_KEY) {
    throw new Error("Gemini API key is not configured. Please check your .env file and rebuild the app.");
  }

  const contents: any[] = messages.filter(m => m.content !== "[Audio Message]").map(m => ({
    role: m.role,
    parts: [{ text: m.content }]
  }));

  if (audioData) {
    contents.push({
      role: 'user',
      parts: [
        { inlineData: { data: audioData, mimeType: 'audio/webm' } },
        { text: "Listen to this audio. Provide both the transcription of what I said and your response as Sangwari in JSON format." }
      ]
    });
  }

  try {
    const config: any = {
      systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
      temperature: 0.3,
      topP: 0.8,
      topK: 40,
    };

    if (audioData) {
      config.responseMimeType = "application/json";
      config.responseSchema = {
        type: Type.OBJECT,
        properties: {
          transcription: { type: Type.STRING },
          response: { type: Type.STRING },
        },
        required: ["transcription", "response"],
      };
    }

    const result = await ai.models.generateContent({
      model: "gemini-2.0-flash", // Use the recommended model for @google/genai
      contents: contents,
      config: config,
    });

    const resultText = result.text || "";
    
    if (audioData || resultText.trim().startsWith('{')) {
      try {
        const parsed = JSON.parse(resultText);
        return {
          transcription: parsed.transcription || "",
          response: parsed.response || resultText
        };
      } catch (e) {
        // Fallback
      }
    }

    return { response: resultText || "Jai Johar! Kuch gadbad ho gaye lagthe, fir se koshish karun." };
  } catch (error: any) {
    console.error("Error calling Gemini API:", error);
    throw new Error(`Gemini API Error: ${error.message || "Unknown error"}`);
  }
}

export async function getSangwariTTS(text: string) {
  if (!GEMINI_API_KEY) {
    throw new Error("Gemini API key is not configured.");
  }

  try {
    const response = await ai.models.generateContent({
      model: "gemini-2.0-flash",
      contents: [{ parts: [{ text: `Say cheerfully as Sangwari: ${text}` }] }],
      config: {
        responseModalities: [Modality.AUDIO],
        speechConfig: {
          voiceConfig: {
            prebuiltVoiceConfig: { voiceName: 'Aoede' }, // Aoede sounds soft and girly
          },
        },
      },
    });

    const base64Audio = response.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
    return base64Audio;
  } catch (error) {
    console.error("Error calling Gemini TTS API:", error);
    return null;
  }
}
