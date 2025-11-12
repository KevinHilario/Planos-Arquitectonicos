import { GoogleGenerativeAI } from "@google/generative-ai";
import dotenv from "dotenv";
dotenv.config();

async function test() {
  console.log("🔑 GEMINI_API_KEY:", process.env.GEMINI_API_KEY ? "Detectada ✅" : "No encontrada ❌");

  const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);

  try {
    const model = genAI.getGenerativeModel({ model: "gemini-2.5-flash" });
    const result = await model.generateContent("Hola, Gemini. Solo prueba.");
    console.log("Gemini respondió:\n", result.response.text());
  } catch (err) {
    console.error("❌ Error real:", err);
  }
}

test();
