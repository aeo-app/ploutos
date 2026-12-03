from __future__ import annotations

from typing import Optional

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException
from pydantic import BaseModel, Field

from core.security import get_current_user_id
from models.seo_models import AnalyseRequest
from routers.aeo_router import BrandDetectRequest, _enforce_domain, detect_brand
from services import trial_service

router = APIRouter(prefix="/api/v1/aeo/trial", tags=["Free trial"])


class TrialStartRequest(AnalyseRequest):
    without_logo: bool = False


class TrialChoiceRequest(BaseModel):
    question: Optional[str] = Field(None, max_length=300)
    topic: Optional[str] = Field(None, max_length=300)


@router.get("", summary="The free trial: each step's status and result, or whether this account can start one")
def trial(user_id: str = Depends(get_current_user_id)):
    return trial_service.view(user_id)


@router.post("", summary="Start the free trial, or carry on with its unfinished steps (finished steps are never made again)")
def start_trial(req: TrialStartRequest, background: BackgroundTasks, user_id: str = Depends(get_current_user_id)):
    _enforce_domain(user_id, req.url, req.company_name)

    def find_brand():
        detect_brand(BrandDetectRequest(url=req.url, company_name=req.company_name), user_id)

    try:
        out, run = trial_service.start(user_id, req, find_brand, without_logo=req.without_logo)
    except trial_service.TrialNotAllowed as e:
        raise HTTPException(status_code=409, detail=str(e))
    if run:
        background.add_task(run.run)
    return out


@router.post("/choice", summary="The customer's pick: the question to work on after the AI check, then the blog topic to write")
def choose(req: TrialChoiceRequest, background: BackgroundTasks, user_id: str = Depends(get_current_user_id)):
    if not (req.question or req.topic):
        raise HTTPException(status_code=422, detail="Pick a question or a blog topic.")
    try:
        out, run = trial_service.choose(user_id, question=req.question, topic=req.topic)
    except trial_service.ChoiceNotAllowed as e:
        raise HTTPException(status_code=409, detail=str(e))
    if run:
        background.add_task(run.run)
    return out
