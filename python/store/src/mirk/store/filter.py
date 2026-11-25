"""Shared JSON value semantics: filtering, equality, and encoding.

Filter order is `where`, then `sortBy`/`sortDir`, then `offset`, then `limit`.
Null and missing sort values land last in both directions. Ties keep insertion
order.
"""

from __future__ import annotations

import json
import math
import re
from typing import Any, Literal, cast

from .canonical import canonical_json
from .types import StoreFilter

__all__ = [
    "FILTER_SCALAR_MESSAGE",
    "INVALID_INDEX_FIELDS_MESSAGE",
    "INVALID_RANGE_BOUND_MESSAGE",
    "IN_SCALAR_MESSAGE",
    "MAX_IN_VALUES",
    "NON_FINITE_NUMBER_MESSAGE",
    "RANGE_OPERATORS",
    "TOO_MANY_IN_VALUES_MESSAGE",
    "RangeBounds",
    "StoreFilterError",
    "StoreFilterErrorCode",
    "apply_filter",
    "assert_identifier",
    "assert_target_identifiers",
    "dumps_json",
    "in_range",
    "index_fields",
    "is_unstorable_identifier",
    "json_equal",
    "matches_where",
    "normalize_json_numbers",
    "sort_key",
    "validate_in_values",
    "validate_where",
    "where_range",
]

FILTER_SCALAR_MESSAGE = "Store filters only support JSON scalar values."
IN_SCALAR_MESSAGE = "Store IN queries only support JSON scalar values."
INVALID_RANGE_BOUND_MESSAGE = "Store range bounds must be finite numbers or strings."
NON_FINITE_NUMBER_MESSAGE = "Store filters only support finite numbers."

MAX_IN_VALUES = 10_000
"""The most values one ``listWhereIn`` call takes, the same on every backend."""
TOO_MANY_IN_VALUES_MESSAGE = f"Store IN queries accept at most {MAX_IN_VALUES} values."

StoreFilterErrorCode = Literal[
    "non-scalar-filter",
    "non-scalar-in-value",
    "invalid-range-bound",
    "non-finite-number",
    "too-many-in-values",
    "invalid-index-fields",
    "invalid-identifier",
    "invalid-filter-string",
]

RANGE_OPERATORS = ("gt", "gte", "lt", "lte")

RangeBounds = list[tuple[str, int | float | str]]
"""A range ``where`` value as ``(operator, bound)`` pairs, in the caller's order."""


class StoreFilterError(ValueError):
    """Raised for a `where` or IN value that is not a JSON scalar or a range,
    and for a range bound that is not a finite number or a string."""

    def __init__(self, code: StoreFilterErrorCode, message: str) -> None:
        super().__init__(message)
        self.code: StoreFilterErrorCode = code


_LONE_SURROGATE = re.compile("[\ud800-\udfff]")

INVALID_FILTER_STRING_MESSAGE = "filter value must not contain a lone surrogate"


def is_unstorable_identifier(text: str) -> bool:
    """True when ``text`` holds U+0000 or a lone surrogate. A SQL driver turns a lone
    surrogate into U+FFFD, so two identifiers would become one, and PostgreSQL text
    holds no U+0000. Every backend refuses both at the port."""
    return "\u0000" in text or _LONE_SURROGATE.search(text) is not None


def assert_identifier(kind: str, value: object) -> None:
    """Refuse a key, collection name, record id or namespace that holds U+0000 or a
    lone surrogate. A value that is not a string is left to the backend's own checks."""
    if isinstance(value, str) and is_unstorable_identifier(value):
        raise StoreFilterError(
            "invalid-identifier", f"{kind} must not contain U+0000 or a lone surrogate"
        )


def assert_target_identifiers(target: dict[str, Any]) -> None:
    """Refuse a versioned-read target's identifiers as the store's own methods do."""
    if target.get("kind") == "key":
        assert_identifier("key", target.get("key"))
    else:
        assert_identifier("collection name", target.get("collection"))
        assert_identifier("record id", target.get("id"))


def _assert_filter_string(value: object) -> None:
    """A string in a filter can never match what is stored, because a stored
    identifier or value with a lone surrogate is not kept as written."""
    if isinstance(value, str) and _LONE_SURROGATE.search(value):
        raise StoreFilterError("invalid-filter-string", INVALID_FILTER_STRING_MESSAGE)


INVALID_INDEX_FIELDS_MESSAGE = "ensureIndex takes a field name or a non-empty list of field names."


def index_fields(fields: object) -> list[str]:
    """The fields one ``ensureIndex`` call declares, in index order, as in TypeScript.

    A string is one field. A field named twice keeps its first place. An empty
    list, or one holding anything but strings, is ``invalid-index-fields``.
    """
    items: list[object]
    if isinstance(fields, str):
        items = [fields]
    elif isinstance(fields, (list, tuple)):
        items = list(cast("list[object] | tuple[object, ...]", fields))
    else:
        items = []
    if not items or not all(isinstance(field, str) for field in items):
        raise StoreFilterError("invalid-index-fields", INVALID_INDEX_FIELDS_MESSAGE)
    return list(dict.fromkeys(cast("list[str]", items)))


_MAX_SAFE_INTEGER = 2**53


def normalize_json_numbers(value: Any) -> Any:
    """Rewrite integral floats as ints, recursively.

    JavaScript has one number type, so ``JSON.stringify(1.0)`` writes ``1`` and
    SQLite's ``json_type`` then reports ``integer``. Python would write ``1.0``
    and get ``real``. Normalizing before encoding keeps the two writers
    indistinguishable to a SQLite reader. Booleans are left alone.
    """
    if isinstance(value, bool):
        return value
    if isinstance(value, float):
        return int(value) if value.is_integer() else value
    if isinstance(value, int) and abs(value) > _MAX_SAFE_INTEGER:
        # JavaScript has only float64, so an integer above 2^53 is stored as its
        # nearest double by the TypeScript writer; match it or the two languages
        # read different values from one file.
        return int(float(value))
    if isinstance(value, list):
        return [normalize_json_numbers(item) for item in cast(list[Any], value)]
    if isinstance(value, dict):
        source = cast(dict[str, Any], value)
        return {key: normalize_json_numbers(item) for key, item in source.items()}
    return value


def dumps_json(value: Any) -> str:
    """Encode JSON the way ``JSON.stringify`` does, everywhere SQLite can see it.

    A missing field is an absent key, never an explicit ``null``: ``where {f:
    None}`` matches a stored null and not a missing key, so writing one for the
    other would change what matches.
    """
    plain = json.loads(
        json.dumps(normalize_json_numbers(value), ensure_ascii=False, allow_nan=False)
    )
    return _stringify_plain_json(plain)


def _stringify_plain_json(value: Any) -> str:
    if isinstance(value, list):
        return "[" + ",".join(_stringify_plain_json(item) for item in cast(list[Any], value)) + "]"
    if isinstance(value, dict):
        record = cast(dict[str, Any], value)
        # ECMAScript enumerates array-index keys first; other keys retain insertion order.
        indices = {
            key: int(key)
            for key in record
            if 0 < len(key) <= 10
            and key.isascii()
            and key.isdecimal()
            and str(int(key)) == key
            and int(key) < 2**32 - 1
        }
        keys = [
            *sorted(indices, key=indices.__getitem__),
            *(key for key in record if key not in indices),
        ]
        return "{" + ",".join(
            canonical_json(key) + ":" + _stringify_plain_json(record[key]) for key in keys
        ) + "}"
    return canonical_json(value)


def is_scalar(value: object) -> bool:
    """True for the JSON scalars a filter may compare against."""
    return value is None or isinstance(value, bool | int | float | str)


def json_equal(a: Any, b: Any) -> bool:
    """Type-aware JSON equality.

    `True` and `1` are different values even though Python compares them equal;
    `1` and `1.0` are the same value because JSON has one number type.
    """
    if isinstance(a, bool) or isinstance(b, bool):
        return a is b
    if a is None or b is None:
        return a is None and b is None
    if isinstance(a, int | float) and isinstance(b, int | float):
        return a == b
    if isinstance(a, str) and isinstance(b, str):
        return a == b
    if isinstance(a, list) and isinstance(b, list):
        xs = cast(list[Any], a)
        ys = cast(list[Any], b)
        return len(xs) == len(ys) and all(json_equal(x, y) for x, y in zip(xs, ys, strict=True))
    if isinstance(a, dict) and isinstance(b, dict):
        left = cast(dict[str, Any], a)
        right = cast(dict[str, Any], b)
        if left.keys() != right.keys():
            return False
        return all(json_equal(left[key], right[key]) for key in left)
    return False


def _is_finite_number(value: int | float) -> bool:
    """True when JavaScript would read the number as finite: an int beyond the
    double range becomes Infinity there, and raises OverflowError in ``isfinite``."""
    try:
        return math.isfinite(value)
    except OverflowError:
        return False


def _is_number(value: Any) -> bool:
    return isinstance(value, int | float) and not isinstance(value, bool)


def _is_non_finite_number(value: Any) -> bool:
    """True for a number (not a bool) that JavaScript would read as NaN or Infinity."""
    return _is_number(value) and not _is_finite_number(value)


def where_range(value: Any) -> RangeBounds | None:
    """Classify a `where` value: None for a scalar, the bounds for a range.

    A dict whose keys are all range operators is a range. Any other non-scalar
    raises ``non-scalar-filter``; a bound that is not a finite number or a
    string raises ``invalid-range-bound``.
    """
    if is_scalar(value):
        if _is_non_finite_number(value):
            raise StoreFilterError("non-finite-number", NON_FINITE_NUMBER_MESSAGE)
        _assert_filter_string(value)
        return None
    if not isinstance(value, dict):
        raise StoreFilterError("non-scalar-filter", FILTER_SCALAR_MESSAGE)
    entries = cast(dict[str, Any], value)
    if not entries or any(key not in RANGE_OPERATORS for key in entries):
        raise StoreFilterError("non-scalar-filter", FILTER_SCALAR_MESSAGE)
    bounds: RangeBounds = []
    for operator, bound in entries.items():
        if isinstance(bound, str) or (_is_number(bound) and _is_finite_number(bound)):
            _assert_filter_string(bound)
            bounds.append((operator, normalize_json_numbers(bound)))
        else:
            raise StoreFilterError("invalid-range-bound", INVALID_RANGE_BOUND_MESSAGE)
    return bounds


def _compare(stored: Any, bound: int | float | str) -> int | None:
    """-1, 0 or 1, or None when the stored value is not of the bound's kind."""
    if isinstance(bound, str):
        if not isinstance(stored, str):
            return None
        return (stored > bound) - (stored < bound)
    if isinstance(stored, bool) or not isinstance(stored, int | float):
        return None
    return (stored > bound) - (stored < bound)


def in_range(stored: Any, bounds: RangeBounds) -> bool:
    """A number bound compares only numbers; a string bound only strings, by code point."""
    for operator, bound in bounds:
        order = _compare(stored, bound)
        if order is None:
            return False
        if operator == "gt" and order <= 0:
            return False
        if operator == "gte" and order < 0:
            return False
        if operator == "lt" and order >= 0:
            return False
        if operator == "lte" and order > 0:
            return False
    return True


def validate_in_values(values: list[Any]) -> None:
    """At most ``MAX_IN_VALUES`` values, each a JSON scalar, each number finite."""
    if len(values) > MAX_IN_VALUES:
        raise StoreFilterError("too-many-in-values", TOO_MANY_IN_VALUES_MESSAGE)
    for value in values:
        _assert_filter_string(value)
        if not is_scalar(value):
            raise StoreFilterError("non-scalar-in-value", IN_SCALAR_MESSAGE)
        if _is_non_finite_number(value):
            raise StoreFilterError("non-finite-number", NON_FINITE_NUMBER_MESSAGE)


def validate_where(where: dict[str, Any]) -> None:
    """Reject invalid `where` values before any row is examined."""
    for value in where.values():
        where_range(value)


def matches_where(item: Any, where: dict[str, Any]) -> bool:
    """Exact match or range on literal top-level keys, ANDed. A dotted name is one key."""
    if not isinstance(item, dict):
        return False
    record = cast(dict[str, Any], item)
    for key, value in where.items():
        if key not in record:
            return False
        bounds = where_range(value)
        if bounds is not None:
            if not in_range(record[key], bounds):
                return False
        elif not json_equal(record[key], normalize_json_numbers(value)):
            return False
    return True


def _rank(value: Any) -> int:
    if isinstance(value, bool):
        return 0
    if isinstance(value, int | float):
        return 1
    if isinstance(value, str):
        return 2
    return 3


def sort_key(value: Any) -> tuple[int, Any]:
    """Deterministic, total sort key.

    Ordering across different JSON types is unspecified by the contract; a type
    rank keeps it deterministic instead of raising.
    """
    rank = _rank(value)
    if rank == 0:
        return (0, 1 if value else 0)
    if rank == 1:
        return (1, float(value))
    if rank == 2:
        return (2, value)
    return (3, json.dumps(value, sort_keys=True, ensure_ascii=False))


def _floor(value: float) -> int:
    return math.floor(value)


def apply_filter(items: list[Any], filter: StoreFilter | None = None) -> list[Any]:
    """Apply where, sort, offset and limit in that order."""
    if not filter:
        return list(items)

    result = list(items)

    where = filter.get("where")
    if where:
        validate_where(where)
        result = [item for item in result if matches_where(item, where)]

    sort_by = filter.get("sortBy")
    if sort_by:
        descending = filter.get("sortDir") == "desc"
        present: list[Any] = []
        absent: list[Any] = []
        for item in result:
            record = cast(dict[str, Any], item) if isinstance(item, dict) else {}
            value = record.get(sort_by)
            (absent if value is None else present).append(item)
        present.sort(
            key=lambda item: sort_key(cast(dict[str, Any], item).get(sort_by)),
            reverse=descending,
        )
        result = present + absent

    offset = filter.get("offset")
    if offset is not None and offset > 0:
        result = result[_floor(offset) :]

    limit = filter.get("limit")
    if limit is not None:
        result = result[: max(0, _floor(limit))]

    return result
