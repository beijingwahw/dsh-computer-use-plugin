"""One local deadline per input request, including time queued on a device."""

from contextvars import ContextVar
from dataclasses import dataclass
from time import monotonic

from .errors import ErrorKind, PhysicalError


class DispatchExpired(PhysicalError):
    """Refused this step before invoking the underlying device."""


@dataclass
class DispatchBudget:
    deadline: float
    started: bool = False

    def check(self) -> None:
        if monotonic() >= self.deadline:
            raise DispatchExpired(
                ErrorKind.ACTION_TIMEOUT, "dispatch budget expired before device operation",
                delivery=None if self.started else "not_sent",
            )

    def begin(self) -> None:
        self.check()
        # Once a native call may have written, later timeouts cannot attest
        # that the whole request was unsent. Releases never call this gate.
        self.started = True


# A task owns one budget. Its serialized worker calls share the same object.
current_budget: ContextVar[DispatchBudget | None] = ContextVar("dsh_dispatch_budget", default=None)


def check_dispatch() -> None:
    budget = current_budget.get()
    if budget is not None:
        budget.check()


def begin_dispatch() -> None:
    budget = current_budget.get()
    if budget is not None:
        budget.begin()
