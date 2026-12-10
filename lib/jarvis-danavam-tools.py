"""
Danavam Tools for OpenJarvis Integration

This module provides OpenJarvis-compatible tools that execute via Danavam's
proxy server. Jarvis acts as the brain (reasoning, planning), Danavam acts
as the hands (execution).

Tools available:
- shell_exec: Execute shell commands via Danavam
- file_read: Read files via Danavam
- file_write: Write files via Danavam
- browser: Browser automation via Danavam
- web_search: Web search via Danavam
- code_interpreter: Code execution via Danavam
"""

import os
import json
import asyncio
import httpx
from typing import Dict, Any, List, Optional
from dataclasses import dataclass

# Danavam proxy configuration
DANAVAM_PROXY_URL = os.environ.get("DANAVAM_PROXY_URL", "http://127.0.0.1:8083")
DANAVAM_TOKEN = os.environ.get("DANAVAM_TOKEN", "")

@dataclass
class ToolResult:
    success: bool
    content: str
    error: Optional[str] = None

class DanavamToolClient:
    """Client for calling Danavam proxy tools."""
    
    def __init__(self, base_url: str = None, token: str = None):
        self.base_url = base_url or DANAVAM_PROXY_URL
        self.token = token or DANAVAM_TOKEN
        self.client = httpx.AsyncClient(timeout=120.0)
    
    async def call_tool(self, tool_name: str, params: Dict[str, Any]) -> ToolResult:
        """Call a tool via Danavam proxy."""
        headers = {}
        if self.token:
            headers["Authorization"] = f"Bearer {self.token}"
        
        try:
            # Danavam proxy uses Anthropic Messages API format
            # We'll call the /v1/messages endpoint with tool calls
            response = await self.client.post(
                f"{self.base_url}/v1/messages",
                headers=headers,
                json={
                    "model": "nvidia/nemotron-3-ultra-550b-a55b",
                    "max_tokens": 4096,
                    "messages": [
                        {
                            "role": "user",
                            "content": f"Execute tool {tool_name} with params: {json.dumps(params)}"
                        }
                    ],
                    "tools": [{
                        "name": tool_name,
                        "description": f"Execute {tool_name} via Danavam",
                        "input_schema": {
                            "type": "object",
                            "properties": params,
                            "required": list(params.keys())
                        }
                    }],
                    "tool_choice": {"type": "tool", "name": tool_name}
                }
            )
            
            if response.status_code == 200:
                data = response.json()
                # Extract tool result from response
                for block in data.get("content", []):
                    if block.get("type") == "tool_use":
                        return ToolResult(success=True, content=json.dumps(block.get("input", {})))
                return ToolResult(success=True, content=str(data))
            else:
                return ToolResult(success=False, error=f"HTTP {response.status_code}: {response.text}")
                
        except Exception as e:
            return ToolResult(success=False, error=str(e))
    
    async def execute_shell(self, command: str, cwd: str = None) -> ToolResult:
        """Execute a shell command via Danavam."""
        # Use direct proxy tool endpoint if available
        return await self.call_tool("system.exec", {"command": command, "cwd": cwd or os.getcwd()})
    
    async def read_file(self, path: str) -> ToolResult:
        """Read a file via Danavam."""
        return await self.call_tool("file.read", {"path": path})
    
    async def write_file(self, path: str, content: str) -> ToolResult:
        """Write a file via Danavam."""
        return await self.call_tool("file.write", {"path": path, "content": content})
    
    async def web_search(self, query: str, max_results: int = 10) -> ToolResult:
        """Search the web via Danavam."""
        return await self.call_tool("web_search", {"query": query, "max_results": max_results})
    
    async def browser_navigate(self, url: str) -> ToolResult:
        """Navigate browser via Danavam."""
        return await self.call_tool("browser.navigate", {"url": url})
    
    async def browser_click(self, selector: str) -> ToolResult:
        """Click element via Danavam."""
        return await self.call_tool("browser.click", {"selector": selector})
    
    async def browser_screenshot(self, path: str = None) -> ToolResult:
        """Take screenshot via Danavam."""
        return await self.call_tool("browser.screenshot", {"path": path})
    
    async def close(self):
        await self.client.aclose()


# Tool definitions for OpenJarvis
DANAVAM_TOOLS = [
    {
        "name": "danavam_shell_exec",
        "description": "Execute a shell command on the local system via Danavam. Use for running commands, scripts, builds, etc.",
        "parameters": {
            "type": "object",
            "properties": {
                "command": {"type": "string", "description": "The shell command to execute"},
                "cwd": {"type": "string", "description": "Working directory (optional)"}
            },
            "required": ["command"]
        }
    },
    {
        "name": "danavam_file_read",
        "description": "Read the contents of a file via Danavam.",
        "parameters": {
            "type": "object",
            "properties": {
                "path": {"type": "string", "description": "Path to the file to read"}
            },
            "required": ["path"]
        }
    },
    {
        "name": "danavam_file_write",
        "description": "Write content to a file via Danavam.",
        "parameters": {
            "type": "object",
            "properties": {
                "path": {"type": "string", "description": "Path to the file to write"},
                "content": {"type": "string", "description": "Content to write to the file"}
            },
            "required": ["path", "content"]
        }
    },
    {
        "name": "danavam_web_search",
        "description": "Search the web for information via Danavam.",
        "parameters": {
            "type": "object",
            "properties": {
                "query": {"type": "string", "description": "Search query"},
                "max_results": {"type": "integer", "description": "Maximum number of results", "default": 10}
            },
            "required": ["query"]
        }
    },
    {
        "name": "danavam_browser_navigate",
        "description": "Navigate to a URL in the browser via Danavam.",
        "parameters": {
            "type": "object",
            "properties": {
                "url": {"type": "string", "description": "URL to navigate to"}
            },
            "required": ["url"]
        }
    },
    {
        "name": "danavam_browser_click",
        "description": "Click an element in the browser via Danavam.",
        "parameters": {
            "type": "object",
            "properties": {
                "selector": {"type": "string", "description": "CSS selector of element to click"}
            },
            "required": ["selector"]
        }
    },
    {
        "name": "danavam_browser_screenshot",
        "description": "Take a screenshot of the current browser page via Danavam.",
        "parameters": {
            "type": "object",
            "properties": {
                "path": {"type": "string", "description": "Path to save screenshot (optional)"}
            }
        }
    },
    {
        "name": "danavam_code_execute",
        "description": "Execute Python code in a sandbox via Danavam.",
        "parameters": {
            "type": "object",
            "properties": {
                "code": {"type": "string", "description": "Python code to execute"},
                "timeout": {"type": "integer", "description": "Timeout in seconds", "default": 30}
            },
            "required": ["code"]
        }
    }
]


# Synchronous wrapper for OpenJarvis tool interface
class DanavamToolsSync:
    """Synchronous wrapper for Danavam tools (OpenJarvis expects sync tools)."""
    
    def __init__(self):
        self.client = DanavamToolClient()
    
    def _run_async(self, coro):
        """Run async coroutine synchronously."""
        try:
            loop = asyncio.get_event_loop()
        except RuntimeError:
            loop = asyncio.new_event_loop()
            asyncio.set_event_loop(loop)
        return loop.run_until_complete(coro)
    
    def shell_exec(self, command: str, cwd: str = None) -> Dict[str, Any]:
        result = self._run_async(self.client.execute_shell(command, cwd))
        return {"success": result.success, "content": result.content, "error": result.error}
    
    def file_read(self, path: str) -> Dict[str, Any]:
        result = self._run_async(self.client.read_file(path))
        return {"success": result.success, "content": result.content, "error": result.error}
    
    def file_write(self, path: str, content: str) -> Dict[str, Any]:
        result = self._run_async(self.client.write_file(path, content))
        return {"success": result.success, "content": result.content, "error": result.error}
    
    def web_search(self, query: str, max_results: int = 10) -> Dict[str, Any]:
        result = self._run_async(self.client.web_search(query, max_results))
        return {"success": result.success, "content": result.content, "error": result.error}
    
    def browser_navigate(self, url: str) -> Dict[str, Any]:
        result = self._run_async(self.client.browser_navigate(url))
        return {"success": result.success, "content": result.content, "error": result.error}
    
    def browser_click(self, selector: str) -> Dict[str, Any]:
        result = self._run_async(self.client.browser_click(selector))
        return {"success": result.success, "content": result.content, "error": result.error}
    
    def browser_screenshot(self, path: str = None) -> Dict[str, Any]:
        result = self._run_async(self.client.browser_screenshot(path))
        return {"success": result.success, "content": result.content, "error": result.error}
    
    def code_execute(self, code: str, timeout: int = 30) -> Dict[str, Any]:
        result = self._run_async(self.client.call_tool("code_interpreter", {"code": code, "timeout": timeout}))
        return {"success": result.success, "content": result.content, "error": result.error}


# Global instance for OpenJarvis
_danavam_tools = None

def get_danavam_tools():
    global _danavam_tools
    if _danavam_tools is None:
        _danavam_tools = DanavamToolsSync()
    return _danavam_tools


# OpenJarvis tool functions (sync interface)
def danavam_shell_exec(command: str, cwd: str = None) -> str:
    """Execute shell command via Danavam."""
    tools = get_danavam_tools()
    result = tools.shell_exec(command, cwd)
    if result["success"]:
        return result["content"]
    else:
        raise Exception(result["error"])

def danavam_file_read(path: str) -> str:
    """Read file via Danavam."""
    tools = get_danavam_tools()
    result = tools.file_read(path)
    if result["success"]:
        return result["content"]
    else:
        raise Exception(result["error"])

def danavam_file_write(path: str, content: str) -> str:
    """Write file via Danavam."""
    tools = get_danavam_tools()
    result = tools.file_write(path, content)
    if result["success"]:
        return "File written successfully"
    else:
        raise Exception(result["error"])

def danavam_web_search(query: str, max_results: int = 10) -> str:
    """Search web via Danavam."""
    tools = get_danavam_tools()
    result = tools.web_search(query, max_results)
    if result["success"]:
        return result["content"]
    else:
        raise Exception(result["error"])

def danavam_browser_navigate(url: str) -> str:
    """Navigate browser via Danavam."""
    tools = get_danavam_tools()
    result = tools.browser_navigate(url)
    if result["success"]:
        return result["content"]
    else:
        raise Exception(result["error"])

def danavam_browser_click(selector: str) -> str:
    """Click browser element via Danavam."""
    tools = get_danavam_tools()
    result = tools.browser_click(selector)
    if result["success"]:
        return result["content"]
    else:
        raise Exception(result["error"])

def danavam_browser_screenshot(path: str = None) -> str:
    """Take screenshot via Danavam."""
    tools = get_danavam_tools()
    result = tools.browser_screenshot(path)
    if result["success"]:
        return result["content"]
    else:
        raise Exception(result["error"])

def danavam_code_execute(code: str, timeout: int = 30) -> str:
    """Execute code via Danavam."""
    tools = get_danavam_tools()
    result = tools.code_execute(code, timeout)
    if result["success"]:
        return result["content"]
    else:
        raise Exception(result["error"])


# Tool registry for OpenJarvis
TOOL_REGISTRY = {
    "danavam_shell_exec": danavam_shell_exec,
    "danavam_file_read": danavam_file_read,
    "danavam_file_write": danavam_file_write,
    "danavam_web_search": danavam_web_search,
    "danavam_browser_navigate": danavam_browser_navigate,
    "danavam_browser_click": danavam_browser_click,
    "danavam_browser_screenshot": danavam_browser_screenshot,
    "danavam_code_execute": danavam_code_execute,
}

# Export tool definitions for OpenJarvis config
def get_tool_definitions():
    """Get tool definitions for OpenJarvis configuration."""
    return DANAVAM_TOOLS

if __name__ == "__main__":
    # Test the tools
    tools = get_danavam_tools()
    
    print("Testing Danavam tools...")
    
    # Test shell
    result = tools.shell_exec("echo Hello from Danavam")
    print(f"Shell: {result}")
    
    # Test file write/read
    result = tools.file_write("test_jarvis.txt", "Hello Jarvis!")
    print(f"Write: {result}")
    
    result = tools.file_read("test_jarvis.txt")
    print(f"Read: {result}")
    
    # Test web search
    result = tools.web_search("Python asyncio tutorial", max_results=3)
    print(f"Search: {result}")
    
    print("All tests completed!")