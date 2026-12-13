"""Exam-mode errors shared by the proposal, import and route modules. A leaf: it imports nothing from the package."""


class SessionOpenError(RuntimeError):
    """The session is still open; its proposals are not shown until it ends."""
