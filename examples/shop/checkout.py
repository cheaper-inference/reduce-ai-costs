# Static demo fixture. The audit reads this file without executing it.
from openai import OpenAI

client = OpenAI()


def shipping_assistant(messages):
    return client.chat.completions.create(
        model="gpt-5.4-mini",
        messages=messages,
        stream=True,
        tools=[{
            "type": "function",
            "function": {
                "name": "lookup_delivery_date",
                "parameters": {
                    "type": "object",
                    "properties": {"order_id": {"type": "string"}},
                    "required": ["order_id"]
                }
            }
        }]
    )
