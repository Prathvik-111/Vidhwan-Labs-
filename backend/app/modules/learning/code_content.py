from __future__ import annotations

import re
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, ValidationError, field_validator

from ...core.crypto import decrypt_json
from ...core.errors import err
from ...core.fields import Code
from ..packs.manifest import PackValidationError

Language = Literal["python", "java", "cpp"]


class LanguageCase(BaseModel):
    model_config = ConfigDict(extra="forbid")
    stdin: str = Field(max_length=10000)
    expectedOutput: str = Field(max_length=10000)


class CaseByLanguage(BaseModel):
    model_config = ConfigDict(extra="forbid")
    python: LanguageCase
    java: LanguageCase
    cpp: LanguageCase


class CodeExample(BaseModel):
    model_config = ConfigDict(extra="forbid")
    input: str = Field(min_length=1, max_length=1000)
    output: str = Field(min_length=1, max_length=1000)
    cases: CaseByLanguage


class CodeProblem(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: str = Field(pattern=r"^[a-z0-9][a-z0-9-]{1,63}$")
    node: Code
    difficulty: int = Field(ge=1, le=5)
    title: str = Field(min_length=1, max_length=120)
    statement: str = Field(min_length=1, max_length=4000)
    examples: list[CodeExample] = Field(min_length=1, max_length=10)
    constraints: list[str] = Field(min_length=1, max_length=20)
    starter: dict[Language, str]
    harnesses: dict[Language, str]
    testCases: list[CaseByLanguage] = Field(min_length=1, max_length=25)
    hints: list[str] = Field(min_length=1, max_length=3)
    solutions: dict[Language, str]

    @field_validator("starter", "harnesses", "solutions")
    @classmethod
    def bounded_code(cls, value: dict[str, str]) -> dict[str, str]:
        if any(not source.strip() or len(source.encode("utf-8")) > 20000 for source in value.values()):
            raise ValueError("code must be non-empty and at most 20000 bytes")
        return value


class AppCodeCase(BaseModel):
    model_config = ConfigDict(extra="forbid")
    stdin: str = Field(max_length=10000)
    expectedOutput: str = Field(max_length=10000)


class AppCodeCases(BaseModel):
    model_config = ConfigDict(extra="forbid")
    python: AppCodeCase
    java: AppCodeCase
    cpp: AppCodeCase


class AppCodeExample(BaseModel):
    model_config = ConfigDict(extra="forbid")
    input: str = Field(min_length=1, max_length=1000)
    output: str = Field(min_length=1, max_length=1000)


class AppCodeProblem(BaseModel):
    model_config = ConfigDict(extra="allow")
    id: str = Field(pattern=r"^[a-z0-9][a-z0-9-]{1,63}$")
    node: Code
    difficulty: int = Field(ge=1, le=5)
    title: str = Field(min_length=1, max_length=120)
    statement: str = Field(min_length=1, max_length=4000)
    examples: list[AppCodeExample] = Field(min_length=1, max_length=10)
    example_cases: list[AppCodeCases] = Field(min_length=1, max_length=10)
    constraints: list[str] = Field(min_length=1, max_length=20)
    starter: dict[Language, str]
    harnesses: dict[Language, str]
    test_cases: list[AppCodeCases] = Field(min_length=1, max_length=25)
    hints: list[str] = Field(min_length=1, max_length=3)
    solution: dict[Language, str]

    @field_validator("starter", "harnesses", "solution")
    @classmethod
    def bounded_code(cls, value: dict[str, str]) -> dict[str, str]:
        if any(not source.strip() or len(source.encode("utf-8")) > 20000 for source in value.values()):
            raise ValueError("code must be non-empty and at most 20000 bytes")
        return value


def validate_code_problems(raw: list[dict], node_codes: set[str]) -> list[CodeProblem]:
    problems: list[CodeProblem] = []
    errors: dict[str, str] = {}
    seen: set[str] = set()
    for index, item in enumerate(raw):
        try:
            problem = CodeProblem.model_validate(item)
        except ValidationError as exc:
            for error in exc.errors():
                path = ".".join(str(part) for part in error["loc"])
                errors[f"codingProblems[{index}].{path}"] = error["msg"]
            continue
        if problem.id in seen:
            errors[f"codingProblems[{index}].id"] = "duplicate problem id"
        if problem.node not in node_codes:
            errors[f"codingProblems[{index}].node"] = "must reference a node in the pack taxonomy"
        for language in ("python", "java", "cpp"):
            if not problem.starter[language].strip():
                errors[f"codingProblems[{index}].starter.{language}"] = "must not be empty"
            if not problem.harnesses[language].strip():
                errors[f"codingProblems[{index}].harnesses.{language}"] = "must not be empty"
            if not problem.solutions[language].strip():
                errors[f"codingProblems[{index}].solutions.{language}"] = "must not be empty"
        if len(problem.testCases) < len(problem.examples):
            errors[f"codingProblems[{index}].testCases"] = "must contain at least as many hidden tests as visible examples"
        seen.add(problem.id)
        problems.append(problem)
    if errors:
        raise PackValidationError(errors)
    return problems


def validate_app_code_problems(raw: list[dict], node_codes: set[str]) -> list[AppCodeProblem]:
    problems: list[AppCodeProblem] = []
    errors: dict[str, str] = {}
    seen: set[str] = set()
    for index, item in enumerate(raw):
        try:
            problem = AppCodeProblem.model_validate(item)
        except ValidationError as exc:
            for error in exc.errors():
                path = ".".join(str(part) for part in error["loc"])
                errors[f"codingProblems[{index}].{path}"] = error["msg"]
            continue
        if problem.id in seen:
            errors[f"codingProblems[{index}].id"] = "duplicate problem id"
        if problem.node not in node_codes:
            errors[f"codingProblems[{index}].node"] = "must reference a node in the pack taxonomy"
        if len(problem.examples) != len(problem.example_cases):
            errors[f"codingProblems[{index}].example_cases"] = "must match the number of examples"
        if len(problem.test_cases) < len(problem.examples):
            errors[f"codingProblems[{index}].test_cases"] = "must contain at least as many tests as visible examples"
        for language in ("python", "java", "cpp"):
            for field, sources in (("starter", problem.starter), ("harnesses", problem.harnesses),
                                   ("solution", problem.solution)):
                if language not in sources:
                    errors[f"codingProblems[{index}].{field}.{language}"] = "required"
        seen.add(problem.id)
        problems.append(problem)
    if errors:
        raise PackValidationError(errors)
    return problems


def public_problem(problem: CodeProblem) -> dict:
    return {
        "id": problem.id,
        "nodeCode": problem.node,
        "difficulty": problem.difficulty,
        "title": problem.title,
        "statement": problem.statement,
        "examples": [{"input": item.input, "output": item.output} for item in problem.examples],
        "constraints": problem.constraints,
        "starter": problem.starter,
        "testCount": len(problem.testCases),
        "hints": problem.hints,
        "maxHintLevel": len(problem.hints),
        "languages": ["python", "java", "cpp"],
        "maxSourceBytes": 20000,
    }


def private_problem(problem: CodeProblem) -> dict:
    return {
        "harnesses": problem.harnesses,
        "examples": [item.cases.model_dump() for item in problem.examples],
        "testCases": [item.model_dump() for item in problem.testCases],
        "solutions": problem.solutions,
    }


def normalize_output(value: str | None) -> str:
    return re.sub(r"\s+", " ", (value or "").strip())


async def find_code_problem(conn, pack_version_id, *, problem_code: str | None = None,
                            node_code: str | None = None, include_private: bool = False):
    if problem_code:
        row = await conn.fetchrow(
            "SELECT cp.id,cp.node_id,cp.public_json,cp.private_encrypted "
            "FROM code_problems cp WHERE cp.pack_version_id=$1 AND cp.problem_code=$2",
            pack_version_id, problem_code)
    elif node_code:
        row = await conn.fetchrow(
            "SELECT cp.id,cp.node_id,cp.public_json,cp.private_encrypted "
            "FROM code_problems cp JOIN taxonomy_nodes n ON n.id=cp.node_id "
            "WHERE cp.pack_version_id=$1 AND n.code=$2 ORDER BY cp.problem_code LIMIT 1",
            pack_version_id, node_code)
    else:
        row = await conn.fetchrow(
            "SELECT cp.id,cp.node_id,cp.public_json,cp.private_encrypted "
            "FROM code_problems cp WHERE cp.pack_version_id=$1 ORDER BY cp.problem_code LIMIT 1",
            pack_version_id)
    if not row:
        raise err("NOT_FOUND", "No coding problem is available for this pack and topic.")
    return {
        "id": row["id"],
        "node_id": row["node_id"],
        "public": row["public_json"],
        "private": decrypt_json(row["private_encrypted"]) if include_private else None,
    }
