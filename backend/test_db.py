import asyncio
from supabase import create_client
from core.config import settings

supabase = create_client(settings.SUPABASE_URL, settings.SUPABASE_KEY)
try:
    res = supabase.table("documents").insert({"org_id": "test", "content": "test"}).execute()
    print(res)
except Exception as e:
    print(e)
