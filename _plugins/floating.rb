module Jekyll
  # A floating note in the left margin (on desktop) or on top of the screen (on mobile).
  # Footnotes and encrypted posts not supported.
  #
  #   {% floating title="A *note* in the margin" text="Optional smaller line." %}
  #   First paragraph of the section.
  #
  #   Last paragraph of the section.
  #   {% endfloating %}
  #
  # Params:
  #   title  - inline markdown
  #   text   - inline markdown, smaller line under the title
  #   anchor - "top" keeps the note beside the first paragraph instead of following the reader
  # At least one of title or text is required.
  class FloatingBlock < Liquid::Block
    ATTR = /(\w+)\s*=\s*(?:"([^"]*)"|'([^']*)'|(\S+))/
    ANCHORS = %w[top].freeze

    def initialize(tag_name, markup, tokens)
      super
      @attrs = {}
      markup.scan(ATTR) { |key, dq, sq, bare| @attrs[key] = dq || sq || bare }
      @title = present(@attrs["title"])
      @text = present(@attrs["text"])
      @anchor = present(@attrs["anchor"])
      if @title.nil? && @text.nil?
        raise Liquid::SyntaxError, "floating: needs title=\"...\" or text=\"...\""
      end
      if @anchor && !ANCHORS.include?(@anchor)
        raise Liquid::SyntaxError, "floating: anchor must be one of #{ANCHORS.join(", ")}, got \"#{@anchor}\""
      end
    end

    def render(context)
      inner = super
      classes = "floating-section"
      classes += " floating-section--anchor-#{@anchor}" if @anchor

      html = +%(<div class="#{classes}" markdown="1">\n)
      html << %(<aside class="floating-note"><div class="floating-inner">)
      html << %(<p class="floating-title" markdown="span">#{@title}</p>) if @title
      html << %(<p class="floating-text" markdown="span">#{@text}</p>) if @text
      html << %(</div></aside>\n\n#{inner.strip}\n\n</div>\n)
    end

    private

    def present(value)
      value unless value.nil? || value.strip.empty?
    end
  end
end

Liquid::Template.register_tag("floating", Jekyll::FloatingBlock)
