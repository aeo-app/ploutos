from __future__ import annotations

import logging
from typing import Optional

from fastapi import APIRouter, Depends, Header, HTTPException
from fastapi.concurrency import run_in_threadpool

from core.security import email_from_authorization, require_admin
from services import canva_reels
from services.canva_service import CanvaError

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api/v1/admin/canva-reels", tags=["Admin Canva reels"])


@router.get("", summary="Which reel maker is in use, and is the company Canva account connected?")
async def reel_maker_status(_: str = Depends(require_admin)):
    return await run_in_threadpool(canva_reels.status)


@router.post("/connect", summary="Start connecting the company Canva account that makes every customer's reels")
async def connect_company_canva(admin_id: str = Depends(require_admin), authorization: Optional[str] = Header(None)):
    try:
        url = await run_in_threadpool(canva_reels.start_connect, admin_id, email_from_authorization(authorization))
    except CanvaError as e:
        raise HTTPException(status_code=503, detail=str(e))
    return {"authorize_url": url}


@router.post("/disconnect", summary="Stop making reels with Canva (the backup reel maker takes over)")
async def disconnect_company_canva(admin_id: str = Depends(require_admin)):
    await run_in_threadpool(canva_reels.disconnect)
    logger.info(f"[canva-reels] company Canva disconnected by admin={admin_id}")
    return await run_in_threadpool(canva_reels.status)
