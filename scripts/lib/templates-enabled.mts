/** Import first in a verify script so templates are on before app modules load. */
process.env.TEMPLATES_ENABLED = "true";
