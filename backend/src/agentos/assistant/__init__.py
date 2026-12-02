"""The AgentOS FAQ assistant: answers questions about AgentOS from its own documentation.

Retrieval-augmented and grounded: answers come from the project's docs, FAQ, role manifests
and documents an operator uploads, with references. The model (when configured) only
rephrases retrieved text, under its own request budget; without it, answers are extractive.
"""
