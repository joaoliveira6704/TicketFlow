-- Name of the person who will use the ticket, if the buyer wants to set it.
ALTER TABLE tickets ADD COLUMN IF NOT EXISTS holder_name TEXT;
