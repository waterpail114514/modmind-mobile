import java.nio.charset.StandardCharsets;
import java.util.Base64;
import org.openzen.zencode.shared.CodePosition;
import org.openzen.zenscript.codemodel.Module;
import org.openzen.zenscript.codemodel.context.CompilingPackage;
import org.openzen.zenscript.codemodel.definition.ZSPackage;
import org.openzen.zenscript.lexer.ParseException;
import org.openzen.zenscript.lexer.ZSTokenParser;
import org.openzen.zenscript.lexer.ZSTokenType;
import org.openzen.zenscript.parser.ParsedFile;
import org.openzen.zenscript.parser.expression.ParsedExpression;
import org.openzen.zenscript.parser.expression.ParsedExpressionString;

public final class MobileZenSyntax {
    // CraftTweaker resolves bracket handlers against the running game's registry.
    // At parse time the payload is text with optional ZenCode expressions.
    private static ParsedExpression bracket(CodePosition position, ZSTokenParser tokens) throws ParseException {
        tokens.required(ZSTokenType.T_IDENTIFIER, "Expected a bracket handler name");
        tokens.required(ZSTokenType.T_COLON, "Expected ':' after bracket handler");
        boolean hasPayload = false;
        while (tokens.optional(ZSTokenType.T_GREATER) == null) {
            if (tokens.peek().type == ZSTokenType.EOF || tokens.getLastWhitespace().contains("\n"))
                throw new ParseException(position, "Missing '>' in bracket expression");
            if (tokens.next().type == ZSTokenType.T_DOLLAR && tokens.getLastWhitespace().isEmpty()
                    && tokens.optional(ZSTokenType.T_AOPEN) != null) {
                ParsedExpression.parse(tokens);
                tokens.required(ZSTokenType.T_ACLOSE, "Expected '}' after expression");
            }
            hasPayload = true;
        }
        if (!hasPayload) throw new ParseException(position, "Empty bracket expression");
        return new ParsedExpressionString(position, "", false);
    }

    public static void main(String[] args) throws Exception {
        String source = new String(System.in.readNBytes(262145), StandardCharsets.UTF_8);
        CompilingPackage scope = new CompilingPackage(new ZSPackage(null, ""), new Module("mobile"));
        try {
            ParsedFile file = ParsedFile.parse(scope, MobileZenSyntax::bracket, "script.zs", source);
            if (file.hasErrors()) throw file.getErrors().get(0);
            System.out.println("OK");
        } catch (ParseException error) {
            String message = error.message == null ? "Syntax error" : error.message;
            byte[] bytes = message.substring(0, Math.min(240, message.length())).getBytes(StandardCharsets.UTF_8);
            System.out.println("ERROR " + Math.max(1, error.position.fromLine) + " "
                    + Math.max(1, error.position.fromLineOffset + 1) + " " + Base64.getEncoder().encodeToString(bytes));
        }
    }
}
