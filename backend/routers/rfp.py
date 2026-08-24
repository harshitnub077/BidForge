from fastapi import APIRouter, File, UploadFile, Form, HTTPException, Depends, Request, BackgroundTasks
from core.auth import get_current_user
from services.ai_layer import ai_service
from services.vector_db import vector_db
from services.main_pipeline import sanitize_rfp_input
from supabase import create_client
from core.config import settings
import uuid

router = APIRouter(prefix="/rfp", tags=["RFP"])

# Global in-memory dictionary to store document processing status
PROCESSING_JOBS = {}

def process_upload_in_background(content: bytes, filename: str, org_id: str, document_id: str, token: str):
    """Background worker to parse, extract metadata, and vectorize."""
    try:
        PROCESSING_JOBS[document_id] = {"status": "parsing", "metadata": None}
        extracted_text = ""
        
        if filename.endswith(('.pdf', '.docx', '.xlsx', '.pptx')):
            import tempfile
            import os
            from markitdown import MarkItDown
            
            md = MarkItDown()
            suffix = f".{filename.split('.')[-1]}"
            with tempfile.NamedTemporaryFile(delete=False, suffix=suffix) as temp_file:
                temp_file.write(content)
                temp_file.flush()
                temp_path = temp_file.name
                
            try:
                result = md.convert(temp_path)
                extracted_text = result.text_content
            finally:
                if os.path.exists(temp_path):
                    os.remove(temp_path)
                    
        elif filename.endswith('.txt'):
            extracted_text = content.decode('utf-8')
            
        if not extracted_text or not extracted_text.strip():
            PROCESSING_JOBS[document_id] = {"status": "error", "error": "Could not extract text from file."}
            return

        # Sanitize input
        safe_text = sanitize_rfp_input(extracted_text)

        # Extract metadata
        PROCESSING_JOBS[document_id]["status"] = "extracting_metadata"
        # Pass only the first 15000 characters to make extraction extremely fast
        metadata = ai_service.extract_rfp_metadata(safe_text[:15000])
        
        # Save metadata to job status BEFORE vectorizing so the UI can proceed!
        PROCESSING_JOBS[document_id]["status"] = "ready"
        PROCESSING_JOBS[document_id]["metadata"] = metadata

        # Continue with embedding in background (doesn't block UI anymore)
        import time
        chunks = [safe_text[i:i+1000] for i in range(0, len(safe_text), 1000)]
        for chunk in chunks:
            embedding = ai_service.generate_embedding(chunk)
            if not any(embedding):
                print(f"Aborting background embedding for {document_id} due to AI error.")
                break
            vector_db.store_embedding(org_id, document_id, chunk, embedding, token)
            time.sleep(4)
            
    except Exception as e:
        print(f"Background processing error for doc {document_id}: {e}")
        PROCESSING_JOBS[document_id] = {"status": "error", "error": str(e)}

@router.get("/status/{document_id}")
def get_upload_status(document_id: str, current_user: dict = Depends(get_current_user)):
    """Polling endpoint for the frontend to check upload status."""
    job = PROCESSING_JOBS.get(document_id)
    if not job:
        raise HTTPException(status_code=404, detail="Document ID not found in processing queue")
    return job

@router.post("/upload")
async def upload_rfp(
    request: Request,
    background_tasks: BackgroundTasks,
    org_id: str = Form(...),
    file: UploadFile = File(...),
    current_user: dict = Depends(get_current_user)
):
    """
    Accepts an RFP file, queues it for background processing, and returns instantly.
    """
    try:
        from supabase.client import ClientOptions
        db_client = create_client(
            settings.SUPABASE_URL, 
            settings.SUPABASE_KEY,
            options=ClientOptions(headers={"Authorization": f"Bearer {current_user['token']}"})
        )
        profile_resp = db_client.table("profiles").select("org_id").eq("id", current_user["user_id"]).execute()
        
        if profile_resp.data and len(profile_resp.data) > 0:
            org_id = profile_resp.data[0]["org_id"]
    except Exception as e:
        print(f"DB org check warning (non-fatal): {str(e)}")

    if not file.filename.endswith(('.txt', '.pdf', '.docx')):
        raise HTTPException(status_code=400, detail="Unsupported file format")

    content = await file.read()
    document_id = str(uuid.uuid4())
    
    # Offload everything to the background
    background_tasks.add_task(
        process_upload_in_background, 
        content, 
        file.filename, 
        org_id, 
        document_id, 
        current_user["token"]
    )

    return {
        "status": "processing",
        "document_id": document_id,
        "filename": file.filename,
        "message": "Upload accepted. Processing in background."
    }
