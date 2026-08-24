import json
from core.config import settings
from groq import Groq

class AILayer:
    def __init__(self):
        self.client = None
        if settings.GROQ_API_KEY:
            self.client = Groq(api_key=settings.GROQ_API_KEY)
        else:
            print("WARNING: GROQ_API_KEY not set. AI generation will be mocked.")

    def generate_text(self, prompt: str, system: str = "", org_id: str = "") -> str:
        if not self.client:
            return f"[Mock Output] No GROQ_API_KEY set. Org: {org_id}"
        
        for attempt in range(3):
            try:
                response = self.client.chat.completions.create(
                    model="openai/gpt-oss-120b",
                    messages=[
                        {"role": "system", "content": system or "You are ProposalAI, an elite B2B proposal writer."},
                        {"role": "user", "content": prompt}
                    ],
                    temperature=0.7,
                    max_tokens=2048,
                )
                return response.choices[0].message.content
            except Exception as e:
                if ("503" in str(e)) and attempt < 2:
                    import time
                    time.sleep(5)
                    continue
                # Fail fast on quota exhaustion
                return f"Error during AI generation (Quota Exhausted): {str(e)}"

    def generate_embedding(self, text: str) -> list[float]:
        # Groq doesn't natively expose embeddings in this environment yet, so we return a mock embedding
        return [0.0] * 768

    def extract_rfp_metadata(self, text: str) -> dict:
        if not self.client:
            return {}
        
        for attempt in range(3):
            try:
                prompt = f"""You are an elite B2B sales strategist and proposal manager. Deeply analyze the following RFP (Request for Proposal) text.
Extract metadata and formulate a highly persuasive, professional sales strategy by returning a strict JSON object with these exact keys. You MUST NOT leave any field blank. If the text does not explicitly state a requirement, use your expert industry knowledge to infer and recommend the best professional response.

- client_name (string): Name of the client requesting the proposal. (Infer from context if not explicitly stated).
- industry (string): The client's industry based on the RFP's context.
- rfp_title (string): The title or main subject of the RFP.
- deal_size (string): Extract the budget if mentioned. If not, estimate a realistic enterprise deal size (e.g., "$250,000 - $500,000") based on the project scope.
- pain_points (string): A comma-separated list of the core pain points or challenges the client is facing.
- compliance_reqs (string): A comma-separated list of strict compliance/security requirements (e.g., SOC 2, HIPAA, ISO 27001). If none are listed, recommend the standard compliance certifications for their industry.
- differentiators (string): Based on their pain points, recommend 3 specific, highly professional technical or business differentiators our company should highlight to win this contract.
- case_studies (string): Recommend 1-2 specific types of past successes or case studies (e.g., "Migrated GlobalBank to AWS with 0 downtime in 3 months") that would best prove our competence for this specific RFP.

Text to analyze:
{text}"""
                response = self.client.chat.completions.create(
                    model="openai/gpt-oss-120b",
                    messages=[
                        {"role": "user", "content": prompt}
                    ],
                    temperature=0.4,
                    response_format={"type": "json_object"}
                )
                text = response.choices[0].message.content.strip()
                return json.loads(text)
            except Exception as e:
                # If we hit a 429 quota limit, do NOT sleep and hang the upload. Just fail fast.
                if "429" in str(e) or "RESOURCE_EXHAUSTED" in str(e):
                    print(f"Extraction error (Quota Exhausted). Failing fast to prevent upload hang.")
                    return {}
                print(f"Extraction error: {e}")
                return {}

ai_service = AILayer()
